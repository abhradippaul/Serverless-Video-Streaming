import "dotenv/config";
import express, { Request, Response } from "express";
import cors from "cors";
import serverless from "serverless-http";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { v4 as uuidv4 } from "uuid";

const app = express();

const AWS_REGION = process.env.AWS_REGION || "ap-south-1";
const S3_BUCKET_NAME = process.env.S3_BUCKET_NAME || "";
const PRESIGNED_URL_EXPIRES_IN = Number(process.env.PRESIGNED_URL_EXPIRES_IN || 300);

const s3Client = new S3Client({
  region: AWS_REGION,
});

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "*",
    methods: ["GET", "POST", "PUT", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json());

app.get("/", (_req: Request, res: Response) => {
  res.json({
    service: "serverless-video-streaming-backend",
    status: "ok",
    endpoints: {
      health: "/health",
      uploadUrl: "/api/videos/upload-url",
    },
  });
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    region: AWS_REGION,
    bucketConfigured: Boolean(S3_BUCKET_NAME),
  });
});

interface UploadUrlRequestBody {
  fileName?: unknown;
  contentType?: unknown;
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

    const { fileName, contentType } = (req.body || {}) as UploadUrlRequestBody;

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

    const command = new PutObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(s3Client, command, {
      expiresIn: PRESIGNED_URL_EXPIRES_IN,
    });

    res.json({
      videoId,
      key,
      uploadUrl,
      expiresIn: PRESIGNED_URL_EXPIRES_IN,
    });
  } catch (error) {
    console.error("Failed to generate presigned upload URL:", error);
    res.status(500).json({ error: "Failed to generate upload URL." });
  }
});

export const handler = serverless(app);

if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => {
    console.log(`Backend server listening on http://localhost:${port}`);
  });
}
