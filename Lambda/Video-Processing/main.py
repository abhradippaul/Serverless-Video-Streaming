"""AWS Lambda worker for Adaptive Bitrate (ABR) HLS video transcoding.

Pipeline: S3 (raw upload) -> SQS -> Lambda (this worker) -> S3 (HLS output).
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote_plus

import boto3
from botocore.exceptions import ClientError

logger = logging.getLogger(__name__)
logger.setLevel(os.getenv("LOG_LEVEL", "INFO").upper())

# Environment configuration
DEST_BUCKET_NAME = os.getenv("DEST_BUCKET_NAME") or os.getenv("S3_BUCKET_NAME", "")
DYNAMODB_TABLE_NAME = os.getenv("DYNAMODB_TABLE_NAME", "")
DEFAULT_USER_ID = os.getenv("DEFAULT_USER_ID", "anonymous")
SOURCE_PREFIX = os.getenv("SOURCE_PREFIX", "raw/").lstrip("/")
DEST_PREFIX = os.getenv("DEST_PREFIX", "hls/").strip("/")
def _resolve_binary(env_var: str, binary_name: str) -> str:
    """Resolve binary from env var, PATH, or standard Lambda Layer /opt/bin."""
    if os.getenv(env_var):
        return os.environ[env_var]
    found = shutil.which(binary_name)
    if found:
        return found
    layer_bin = Path("/opt/bin") / binary_name
    if layer_bin.is_file():
        return str(layer_bin)
    return binary_name


FFMPEG_BIN = _resolve_binary("FFMPEG_PATH", "ffmpeg")
FFPROBE_BIN = _resolve_binary("FFPROBE_PATH", "ffprobe")
FFMPEG_PRESET = os.getenv("FFMPEG_PRESET", "veryfast")
HLS_SEGMENT_TIME = int(os.getenv("HLS_SEGMENT_TIME", "2"))
UPLOAD_WORKERS = int(os.getenv("UPLOAD_WORKERS", "8"))

UUID_PREFIX_RE = re.compile(
    r"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:-|$)"
)
VIDEO_STREAM_RES_RE = re.compile(r"Stream\s+#\d+:\d+.*?Video:.*?,\s*(\d{2,5})x(\d{2,5})\b")
AUDIO_STREAM_RE = re.compile(r"Stream\s+#\d+:\d+.*?Audio:")

HLS_CONTENT_TYPES = {
    ".m3u8": "application/vnd.apple.mpegurl",
    ".ts": "video/mp2t",
}


@dataclass(frozen=True)
class Rendition:
    """Single ABR video/audio quality profile."""

    name: str
    height: int
    video_bitrate: str
    maxrate: str
    bufsize: str
    audio_bitrate: str


ABR_LADDER: tuple[Rendition, ...] = (
    Rendition("360p", 360, "800k", "856k", "1200k", "96k"),
    Rendition("480p", 480, "1400k", "1498k", "2100k", "128k"),
    Rendition("720p", 720, "2800k", "2996k", "4200k", "128k"),
    Rendition("1080p", 1080, "5000k", "5350k", "7500k", "192k"),
)

_s3_client: Any = None
_dynamodb_table: Any = None


def get_s3_client() -> Any:
    """Return a lazily initialized boto3 S3 client."""
    global _s3_client
    if _s3_client is None:
        _s3_client = boto3.client("s3")
    return _s3_client


def get_dynamodb_table() -> Any:
    """Return a lazily initialized boto3 DynamoDB Table resource, or None if unconfigured."""
    global _dynamodb_table
    if not DYNAMODB_TABLE_NAME:
        return None
    if _dynamodb_table is None:
        _dynamodb_table = boto3.resource("dynamodb").Table(DYNAMODB_TABLE_NAME)
    return _dynamodb_table


def update_video_status(
    video_id: str,
    status: str,
    *,
    hls_key: str | None = None,
    hls_url: str | None = None,
    renditions: list[str] | None = None,
    error_message: str | None = None,
    raw_key: str | None = None,
    bucket: str | None = None,
) -> None:
    """Update video processing status and metadata in DynamoDB if configured."""
    table = get_dynamodb_table()
    if table is None:
        return

    now = datetime.now(timezone.utc).isoformat()
    expr_names = {"#status": "status"}
    expr_values: dict[str, Any] = {
        ":status": status,
        ":updated_at": now,
        ":video_id": video_id,
        ":created_at": now,
        ":error_message": error_message,
    }
    set_clauses = [
        "#status = :status",
        "updated_at = :updated_at",
        "error_message = :error_message",
        "video_id = if_not_exists(video_id, :video_id)",
        "created_at = if_not_exists(created_at, :created_at)",
    ]

    if hls_key is not None:
        set_clauses.append("hls_key = :hls_key")
        expr_values[":hls_key"] = hls_key
    if hls_url is not None:
        set_clauses.append("hls_url = :hls_url")
        expr_values[":hls_url"] = hls_url
    if renditions is not None:
        set_clauses.append("renditions = :renditions")
        expr_values[":renditions"] = renditions
    if raw_key is not None:
        set_clauses.append("raw_key = if_not_exists(raw_key, :raw_key)")
        expr_values[":raw_key"] = raw_key
    if bucket is not None:
        set_clauses.append("#bucket = if_not_exists(#bucket, :bucket)")
        expr_names["#bucket"] = "bucket"
        expr_values[":bucket"] = bucket

    try:
        table.update_item(
            Key={"user_id": DEFAULT_USER_ID, "job_id": video_id},
            UpdateExpression="SET " + ", ".join(set_clauses),
            ExpressionAttributeNames=expr_names,
            ExpressionAttributeValues=expr_values,
        )
    except ClientError:
        logger.exception("Failed to update DynamoDB status=%s for video_id=%s", status, video_id)


def extract_video_id(s3_key: str) -> str:
    """Derive a stable video ID from an S3 key like 'raw/<uuid>-name.mp4'."""
    filename = Path(s3_key).name
    match = UUID_PREFIX_RE.match(filename)
    if match:
        return match.group(1)
    return Path(filename).stem or "video"


def _has_ffprobe() -> bool:
    """Return True if ffprobe is executable."""
    return Path(FFPROBE_BIN).is_file() or shutil.which(FFPROBE_BIN) is not None


def probe_media(input_path: Path) -> tuple[int, bool]:
    """Return (video_height, has_audio) using ffprobe, or ffmpeg -i fallback."""
    if _has_ffprobe():
        cmd = [
            FFPROBE_BIN,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,height",
            "-of",
            "json",
            str(input_path),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, check=True)
        streams = json.loads(result.stdout or "{}").get("streams", [])

        height = 0
        has_audio = False
        for stream in streams:
            codec_type = stream.get("codec_type")
            if codec_type == "video" and stream.get("height"):
                height = max(height, int(stream["height"]))
            elif codec_type == "audio":
                has_audio = True
    else:
        cmd = [FFMPEG_BIN, "-hide_banner", "-i", str(input_path)]
        result = subprocess.run(cmd, capture_output=True, text=True)
        output = (result.stderr or "") + "\n" + (result.stdout or "")
        heights = [int(m.group(2)) for m in VIDEO_STREAM_RES_RE.finditer(output)]
        height = max(heights) if heights else 0
        has_audio = bool(AUDIO_STREAM_RE.search(output))

    if height <= 0:
        raise ValueError(f"No valid video stream found in {input_path.name}")

    return height, has_audio


def select_renditions(source_height: int) -> list[Rendition]:
    """Select ABR renditions without upscaling above the source resolution."""
    selected = [r for r in ABR_LADDER if r.height <= source_height]
    return selected or [ABR_LADDER[0]]


def build_ffmpeg_hls_command(
    input_path: Path,
    output_dir: Path,
    renditions: list[Rendition],
    has_audio: bool,
) -> list[str]:
    """Build a single-pass FFmpeg command producing ABR variants and master.m3u8."""
    count = len(renditions)
    split_labels = "".join(f"[v{i}]" for i in range(count))
    filter_parts = [f"[0:v]split={count}{split_labels}"]

    for i, r in enumerate(renditions):
        filter_parts.append(f"[v{i}]scale=-2:{r.height}[v{i}out]")

    cmd: list[str] = [
        FFMPEG_BIN,
        "-y",
        "-i",
        str(input_path),
        "-filter_complex",
        ";".join(filter_parts),
    ]

    var_stream_entries: list[str] = []
    for i, r in enumerate(renditions):
        cmd.extend(["-map", f"[v{i}out]"])
        if has_audio:
            cmd.extend(["-map", "0:a:0"])
            var_stream_entries.append(f"v:{i},a:{i},name:{r.name}")
        else:
            var_stream_entries.append(f"v:{i},name:{r.name}")

        cmd.extend(
            [
                f"-c:v:{i}",
                "libx264",
                f"-b:v:{i}",
                r.video_bitrate,
                f"-maxrate:v:{i}",
                r.maxrate,
                f"-bufsize:v:{i}",
                r.bufsize,
                f"-preset:v:{i}",
                FFMPEG_PRESET,
                f"-profile:v:{i}",
                "main",
                f"-g:v:{i}",
                "48",
                f"-keyint_min:v:{i}",
                "48",
                f"-sc_threshold:v:{i}",
                "0",
            ]
        )

        if has_audio:
            cmd.extend(
                [
                    f"-c:a:{i}",
                    "aac",
                    f"-b:a:{i}",
                    r.audio_bitrate,
                    f"-ac:a:{i}",
                    "2",
                    f"-ar:a:{i}",
                    "48000",
                ]
            )

    segment_pattern = str(output_dir / "%v" / "segment_%03d.ts")
    playlist_pattern = str(output_dir / "%v" / "index.m3u8")

    cmd.extend(
        [
            "-f",
            "hls",
            "-hls_time",
            str(HLS_SEGMENT_TIME),
            "-hls_playlist_type",
            "vod",
            "-hls_flags",
            "independent_segments",
            "-hls_segment_type",
            "mpegts",
            "-hls_segment_filename",
            segment_pattern,
            "-master_pl_name",
            "master.m3u8",
            "-var_stream_map",
            " ".join(var_stream_entries),
            playlist_pattern,
        ]
    )
    return cmd


def transcode_to_hls(input_path: Path, output_dir: Path) -> list[Rendition]:
    """Probe the source video and transcode it into ABR HLS playlists/segments."""
    source_height, has_audio = probe_media(input_path)
    renditions = select_renditions(source_height)

    for r in renditions:
        (output_dir / r.name).mkdir(parents=True, exist_ok=True)

    cmd = build_ffmpeg_hls_command(input_path, output_dir, renditions, has_audio)
    logger.info(
        "Running FFmpeg ABR transcode: renditions=%s has_audio=%s",
        [r.name for r in renditions],
        has_audio,
    )
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        logger.error("FFmpeg stderr:\n%s", result.stderr)
        raise RuntimeError(f"FFmpeg failed with exit code {result.returncode}")

    return renditions


def upload_hls_directory(
    s3_client: Any,
    output_dir: Path,
    dest_bucket: str,
    dest_key_prefix: str,
) -> int:
    """Upload all generated HLS manifests and segments to S3 concurrently."""
    files = [p for p in output_dir.rglob("*") if p.is_file()]
    if not files:
        raise RuntimeError(f"No HLS output files generated in {output_dir}")

    def _upload_file(file_path: Path) -> str:
        rel_path = file_path.relative_to(output_dir).as_posix()
        s3_key = f"{dest_key_prefix}/{rel_path}" if dest_key_prefix else rel_path
        ext = file_path.suffix.lower()
        content_type = HLS_CONTENT_TYPES.get(ext, "application/octet-stream")
        cache_control = (
            "public, max-age=31536000, immutable"
            if ext == ".ts"
            else "public, max-age=300"
        )
        s3_client.upload_file(
            str(file_path),
            dest_bucket,
            s3_key,
            ExtraArgs={
                "ContentType": content_type,
                "CacheControl": cache_control,
            },
        )
        return s3_key

    uploaded_count = 0
    with ThreadPoolExecutor(max_workers=UPLOAD_WORKERS) as executor:
        futures = [executor.submit(_upload_file, file_path) for file_path in files]
        for future in as_completed(futures):
            future.result()
            uploaded_count += 1

    return uploaded_count


def process_s3_object(source_bucket: str, source_key: str) -> dict[str, Any]:
    """Download an S3 video, transcode to ABR HLS, and upload to destination S3."""
    if SOURCE_PREFIX and not source_key.startswith(SOURCE_PREFIX):
        logger.info("Skipping key outside SOURCE_PREFIX (%s): %s", SOURCE_PREFIX, source_key)
        return {"status": "skipped", "key": source_key}

    if DEST_PREFIX and source_key.startswith(f"{DEST_PREFIX}/"):
        logger.info("Skipping key already under DEST_PREFIX (%s): %s", DEST_PREFIX, source_key)
        return {"status": "skipped", "key": source_key}

    dest_bucket = DEST_BUCKET_NAME or source_bucket
    video_id = extract_video_id(source_key)
    dest_key_prefix = f"{DEST_PREFIX}/{video_id}" if DEST_PREFIX else video_id
    s3_client = get_s3_client()

    update_video_status(
        video_id,
        "PROCESSING",
        raw_key=source_key,
        bucket=dest_bucket,
    )

    try:
        with tempfile.TemporaryDirectory(prefix="hls-worker-") as tmp_dir:
            tmp_path = Path(tmp_dir)
            input_path = tmp_path / (Path(source_key).name or "input.mp4")
            output_dir = tmp_path / "hls"
            output_dir.mkdir(parents=True, exist_ok=True)

            logger.info("Downloading s3://%s/%s", source_bucket, source_key)
            s3_client.download_file(source_bucket, source_key, str(input_path))

            renditions = transcode_to_hls(input_path, output_dir)
            uploaded_count = upload_hls_directory(
                s3_client, output_dir, dest_bucket, dest_key_prefix
            )
    except Exception as exc:
        update_video_status(
            video_id,
            "FAILED",
            error_message=str(exc)[:500],
            raw_key=source_key,
            bucket=dest_bucket,
        )
        raise

    master_key = f"{dest_key_prefix}/master.m3u8"
    region = s3_client.meta.region_name or os.getenv("AWS_REGION", "ap-south-1")
    hls_url = f"https://{dest_bucket}.s3.{region}.amazonaws.com/{master_key}"
    rendition_names = [r.name for r in renditions]

    update_video_status(
        video_id,
        "COMPLETED",
        hls_key=master_key,
        hls_url=hls_url,
        renditions=rendition_names,
        error_message=None,
        raw_key=source_key,
        bucket=dest_bucket,
    )

    logger.info(
        "Completed HLS transcode: s3://%s/%s (%d files, renditions=%s)",
        dest_bucket,
        master_key,
        uploaded_count,
        rendition_names,
    )
    return {
        "status": "completed",
        "video_id": video_id,
        "dest_bucket": dest_bucket,
        "master_playlist_key": master_key,
        "hls_url": hls_url,
        "renditions": rendition_names,
        "uploaded_files": uploaded_count,
    }


def _extract_s3_records(sqs_body: str) -> list[tuple[str, str]]:
    """Parse an SQS message body containing an S3 event notification."""
    payload = json.loads(sqs_body)
    if payload.get("Event") == "s3:TestEvent":
        logger.info("Ignoring S3 test event.")
        return []

    records: list[tuple[str, str]] = []
    for s3_record in payload.get("Records", []):
        s3_info = s3_record.get("s3", {})
        bucket_name = s3_info.get("bucket", {}).get("name")
        object_key = s3_info.get("object", {}).get("key")
        if bucket_name and object_key:
            records.append((bucket_name, unquote_plus(object_key)))
    return records


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    """AWS Lambda entrypoint for SQS-triggered S3 video processing."""
    batch_item_failures: list[dict[str, str]] = []

    for sqs_record in event.get("Records", []):
        message_id = sqs_record.get("messageId", "")
        try:
            s3_records = _extract_s3_records(sqs_record.get("body", "{}"))
            for bucket_name, object_key in s3_records:
                process_s3_object(bucket_name, object_key)
        except Exception:
            logger.exception("Failed processing SQS messageId=%s", message_id)
            if message_id:
                batch_item_failures.append({"itemIdentifier": message_id})

    return {"batchItemFailures": batch_item_failures}
