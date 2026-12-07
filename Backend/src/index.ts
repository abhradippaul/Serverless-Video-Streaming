import "dotenv/config";
import express, { Request, Response } from "express";
import cors from "cors";
import serverless from "serverless-http";
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { v4 as uuidv4 } from "uuid";

const app = express();

const AWS_REGION = process.env.AWS_REGION || "ap-south-1";
const S3_BUCKET_NAME = process.env.S3_BUCKET_NAME || "";
const DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "";
const DEFAULT_USER_ID = process.env.DEFAULT_USER_ID || "anonymous";
const PRESIGNED_URL_EXPIRES_IN = Number(process.env.PRESIGNED_URL_EXPIRES_IN || 300);

const s3Client = new S3Client({
  region: AWS_REGION,
});

const ddbClient = new DynamoDBClient({
  region: AWS_REGION,
});

const docClient = DynamoDBDocumentClient.from(ddbClient, {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});

export type VideoProcessingStatus =
  | "PENDING_UPLOAD"
  | "UPLOADED"
  | "PROCESSING"
  | "COMPLETED"
  | "FAILED";

export interface VideoRecord {
  user_id: string;
  job_id: string;
  video_id: string;
  file_name: string;
  content_type: string;
  file_size: number | null;
  raw_key: string;
  bucket: string;
  hls_key: string | null;
  hls_url: string | null;
  status: VideoProcessingStatus;
  renditions: string[];
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

const VALID_STATUSES = new Set<VideoProcessingStatus>([
  "PENDING_UPLOAD",
  "UPLOADED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
]);

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "*",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json());

function resolveUserId(req: Request): string {
  const headerUser = req.header("x-user-id");
  if (headerUser && headerUser.trim()) {
    return headerUser.trim();
  }
  const queryUser = typeof req.query.userId === "string" ? req.query.userId.trim() : "";
  if (queryUser) {
    return queryUser;
  }
  return DEFAULT_USER_ID;
}

app.get("/", (_req: Request, res: Response) => {
  res.json({
    service: "serverless-video-streaming-backend",
    status: "ok",
    endpoints: {
      health: "/health",
      uploadUrl: "/api/videos/upload-url",
      videos: "/api/videos",
      videoDetail: "/api/videos/:videoId",
      videoStatus: "/api/videos/:videoId/status",
    },
  });
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    region: AWS_REGION,
    bucketConfigured: Boolean(S3_BUCKET_NAME),
    dynamoDbConfigured: Boolean(DYNAMODB_TABLE_NAME),
  });
});

interface UploadUrlRequestBody {
  fileName?: unknown;
  contentType?: unknown;
  fileSize?: unknown;
  userId?: unknown;
}

function sanitizeFileName(fileName: string): string {
  const baseName = fileName.split(/[\\/]/).pop() || "video";
  return baseName.replace(/[^a-zA-Z0-9._-]/g, "_");
}

app.post("/api/videos/upload-url", async (req: Request, res: Response) => {
  try {
    if (!S3_BUCKET_NAME) {
      res.status(500).json({
        error: "Server configuration error: S3_BUCKET_NAME is not set.",
      });
      return;
    }

    const { fileName, contentType, fileSize, userId } = (req.body ||
      {}) as UploadUrlRequestBody;

    if (typeof fileName !== "string" || !fileName.trim()) {
      res.status(400).json({ error: "fileName is required." });
      return;
    }

    if (typeof contentType !== "string" || !contentType.startsWith("video/")) {
      res.status(400).json({
        error: "contentType must be a valid video MIME type (e.g. video/mp4).",
      });
      return;
    }

    const videoId = uuidv4();
    const safeFileName = sanitizeFileName(fileName.trim());
    const key = `raw/${videoId}-${safeFileName}`;
    const resolvedUserId =
      typeof userId === "string" && userId.trim()
        ? userId.trim()
        : resolveUserId(req);
    const now = new Date().toISOString();

    const command = new PutObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(s3Client, command, {
      expiresIn: PRESIGNED_URL_EXPIRES_IN,
    });

    if (DYNAMODB_TABLE_NAME) {
      const item: VideoRecord = {
        user_id: resolvedUserId,
        job_id: videoId,
        video_id: videoId,
        file_name: fileName.trim(),
        content_type: contentType,
        file_size:
          typeof fileSize === "number" && Number.isFinite(fileSize)
            ? fileSize
            : null,
        raw_key: key,
        bucket: S3_BUCKET_NAME,
        hls_key: null,
        hls_url: null,
        status: "PENDING_UPLOAD",
        renditions: [],
        error_message: null,
        created_at: now,
        updated_at: now,
      };

      await docClient.send(
        new PutCommand({
          TableName: DYNAMODB_TABLE_NAME,
          Item: item,
        })
      );
    }

    res.json({
      videoId,
      key,
      uploadUrl,
      expiresIn: PRESIGNED_URL_EXPIRES_IN,
      status: "PENDING_UPLOAD" as VideoProcessingStatus,
    });
  } catch (error) {
    console.error("Failed to generate presigned upload URL:", error);
    res.status(500).json({ error: "Failed to generate upload URL." });
  }
});

app.get("/api/videos", async (req: Request, res: Response) => {
  try {
    if (!DYNAMODB_TABLE_NAME) {
      res.status(500).json({
        error: "Server configuration error: DYNAMODB_TABLE_NAME is not set.",
      });
      return;
    }

    const userId = resolveUserId(req);
    const result = await docClient.send(
      new QueryCommand({
        TableName: DYNAMODB_TABLE_NAME,
        KeyConditionExpression: "user_id = :uid",
        ExpressionAttributeValues: {
          ":uid": userId,
        },
      })
    );

    const items = ((result.Items || []) as VideoRecord[]).sort((a, b) =>
      (b.created_at || "").localeCompare(a.created_at || "")
    );

    res.json({ videos: items });
  } catch (error) {
    console.error("Failed to fetch videos from DynamoDB:", error);
    res.status(500).json({ error: "Failed to fetch videos." });
  }
});

app.get("/api/videos/:videoId", async (req: Request, res: Response) => {
  try {
    if (!DYNAMODB_TABLE_NAME) {
      res.status(500).json({
        error: "Server configuration error: DYNAMODB_TABLE_NAME is not set.",
      });
      return;
    }

    const videoId = String(req.params.videoId || "").trim();
    if (!videoId) {
      res.status(400).json({ error: "videoId is required." });
      return;
    }

    const userId = resolveUserId(req);
    const result = await docClient.send(
      new GetCommand({
        TableName: DYNAMODB_TABLE_NAME,
        Key: {
          user_id: userId,
          job_id: videoId,
        },
      })
    );

    if (!result.Item) {
      res.status(404).json({ error: "Video not found." });
      return;
    }

    res.json({ video: result.Item as VideoRecord });
  } catch (error) {
    console.error("Failed to fetch video from DynamoDB:", error);
    res.status(500).json({ error: "Failed to fetch video." });
  }
});

interface UpdateStatusBody {
  status?: unknown;
  errorMessage?: unknown;
  userId?: unknown;
}

app.patch("/api/videos/:videoId/status", async (req: Request, res: Response) => {
  try {
    if (!DYNAMODB_TABLE_NAME) {
      res.status(500).json({
        error: "Server configuration error: DYNAMODB_TABLE_NAME is not set.",
      });
      return;
    }

    const videoId = String(req.params.videoId || "").trim();
    if (!videoId) {
      res.status(400).json({ error: "videoId is required." });
      return;
    }

    const { status, errorMessage, userId } = (req.body || {}) as UpdateStatusBody;
    if (
      typeof status !== "string" ||
      !VALID_STATUSES.has(status as VideoProcessingStatus)
    ) {
      res.status(400).json({
        error:
          "Invalid status. Must be one of PENDING_UPLOAD, UPLOADED, PROCESSING, COMPLETED, FAILED.",
      });
      return;
    }

    const resolvedUserId =
      typeof userId === "string" && userId.trim()
        ? userId.trim()
        : resolveUserId(req);
    const now = new Date().toISOString();
    const cleanError =
      typeof errorMessage === "string" && errorMessage.trim()
        ? errorMessage.trim()
        : null;

    const result = await docClient.send(
      new UpdateCommand({
        TableName: DYNAMODB_TABLE_NAME,
        Key: {
          user_id: resolvedUserId,
          job_id: videoId,
        },
        UpdateExpression:
          "SET #status = :status, updated_at = :updatedAt, error_message = :errorMessage",
        ConditionExpression: "attribute_exists(job_id)",
        ExpressionAttributeNames: {
          "#status": "status",
        },
        ExpressionAttributeValues: {
          ":status": status,
          ":updatedAt": now,
          ":errorMessage": cleanError,
        },
        ReturnValues: "ALL_NEW",
      })
    );

    res.json({ video: result.Attributes as VideoRecord });
  } catch (error) {
    const errName = error instanceof Error ? error.name : "";
    if (errName === "ConditionalCheckFailedException") {
      res.status(404).json({ error: "Video record not found." });
      return;
    }
    console.error("Failed to update video status in DynamoDB:", error);
    res.status(500).json({ error: "Failed to update video status." });
  }
});

async function deleteS3Prefix(bucket: string, prefix: string): Promise<void> {
  let continuationToken: string | undefined;
  do {
    const listed = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );

    const objects = (listed.Contents || [])
      .map((obj) => obj.Key)
      .filter((key): key is string => Boolean(key))
      .map((Key) => ({ Key }));

    if (objects.length > 0) {
      await s3Client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: objects, Quiet: true },
        })
      );
    }

    continuationToken = listed.IsTruncated
      ? listed.NextContinuationToken
      : undefined;
  } while (continuationToken);
}

app.delete("/api/videos/:videoId", async (req: Request, res: Response) => {
  try {
    if (!DYNAMODB_TABLE_NAME) {
      res.status(500).json({
        error: "Server configuration error: DYNAMODB_TABLE_NAME is not set.",
      });
      return;
    }

    const videoId = String(req.params.videoId || "").trim();
    if (!videoId) {
      res.status(400).json({ error: "videoId is required." });
      return;
    }

    const userId = resolveUserId(req);
    const existing = await docClient.send(
      new GetCommand({
        TableName: DYNAMODB_TABLE_NAME,
        Key: {
          user_id: userId,
          job_id: videoId,
        },
      })
    );

    if (!existing.Item) {
      res.status(404).json({ error: "Video not found." });
      return;
    }

    const record = existing.Item as VideoRecord;
    const bucket = record.bucket || S3_BUCKET_NAME;

    if (bucket) {
      if (record.raw_key) {
        await s3Client.send(
          new DeleteObjectCommand({
            Bucket: bucket,
            Key: record.raw_key,
          })
        );
      }
      await deleteS3Prefix(bucket, `hls/${videoId}/`);
    }

    await docClient.send(
      new DeleteCommand({
        TableName: DYNAMODB_TABLE_NAME,
        Key: {
          user_id: userId,
          job_id: videoId,
        },
      })
    );

    res.json({ deleted: true, videoId });
  } catch (error) {
    console.error("Failed to delete video:", error);
    res.status(500).json({ error: "Failed to delete video." });
  }
});

export const handler = serverless(app);

if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => {
    console.log(`Backend server listening on http://localhost:${port}`);
  });
}
