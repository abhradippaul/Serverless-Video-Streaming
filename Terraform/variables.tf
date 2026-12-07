variable "aws_region" {
  description = "AWS region to deploy resources to"
  type        = string
  default     = "ap-south-1"
}

variable "aws_profile" {
  description = "AWS profile to use for authentication"
  type        = string
  default     = "pa-abhradip"
}

variable "project_name" {
  description = "Project name"
  type        = string
  default     = "serverless-video-streaming"
}

variable "video_storage_bucket_name" {
  description = "Bucket name for video storage"
  type        = string
  default     = "video-storage-bucket"
}

variable "tags" {
  type        = map(string)
  description = "Tags to apply to the S3 bucket."
  default = {
    Name        = "File-Storage-AWS"
    Environment = "Dev"
    Project     = "File-Storage-AWS"
  }
}

variable "sqs_video_processing_queue_name" {
  type        = string
  description = "The name of the SQS queue for S3 object deletion events."
  default     = "sqs-video-processing-queue"
}

variable "sqs_delay_seconds" {
  type        = number
  description = "The time in seconds that the delivery of all messages in the queue will be delayed."
  default     = 0
}

variable "sqs_max_message_size" {
  type        = number
  description = "The limit of how many bytes a message can contain before Amazon SQS rejects it."
  default     = 262144
}

variable "sqs_message_retention_seconds" {
  type        = number
  description = "The number of seconds Amazon SQS retains a message."
  default     = 86400
}

variable "sqs_receive_wait_time_seconds" {
  type        = number
  description = "The time for which a ReceiveMessage call will wait for a message to arrive."
  default     = 0
}

variable "sqs_visibility_timeout_seconds" {
  type        = number
  description = "The visibility timeout for the queue in seconds."
  default     = 300
}

variable "metadata_dynamodb_table_name" {
  type        = string
  description = "The name of the DynamoDB table for metadata."
  default     = "metadata-dynamodb-table"
}

variable "video_streaming_backend_lambda_name" {
  type        = string
  description = "The name of the Lambda function."
  default     = "video-streaming-backend-lambda"
}

variable "backend_source_path" {
  type        = string
  description = "Path to the source code (directory containing Dockerfile)."
  default     = "../Backend"
}

variable "frontend_source_path" {
  type        = string
  description = "Path to the source code (directory containing Dockerfile)."
  default     = "../Frontend"
}

variable "backend_lambda_handler" {
  type        = string
  description = "The handler for the Lambda function."
  default     = "index.handler"
}

variable "backend_lambda_runtime" {
  type        = string
  description = "The runtime for the Lambda function."
  default     = "nodejs24.x"
}

variable "backend_lambda_architecture" {
  type        = string
  description = "The architecture for the Lambda function."
  default     = "arm64"
}

variable "backend_lambda_memory_size" {
  type        = number
  description = "The memory size of the Lambda function."
  default     = 128
}

variable "backend_lambda_timeout" {
  type        = number
  description = "The timeout for the Lambda function."
  default     = 30
}

variable "api_name" {
  type        = string
  description = "The name of the API Gateway HTTP API."
  default     = "video-streaming-api"
}

variable "stage_name" {
  type        = string
  description = "The name of the API Gateway stage to deploy."
  default     = "$default"
}

variable "route_key" {
  type        = string
  description = "The route key for the API Gateway route (e.g. 'ANY /{proxy+}')."
  default     = "ANY /{proxy+}"
}

variable "s3_bucket_for_frontend_storage" {
  type    = string
  default = "video-streaming-frontend-s3-bucket"
}

variable "video_processor_lambda_name" {
  type        = string
  description = "The name of the video processor Lambda function."
  default     = "video-streaming-processor-lambda"
}

variable "video_processor_source_path" {
  type        = string
  description = "Path to the Python video processor source directory."
  default     = "../Lambda/Video-Processing"
}

variable "video_processor_lambda_handler" {
  type        = string
  description = "The handler for the video processor Lambda function."
  default     = "main.lambda_handler"
}

variable "video_processor_lambda_runtime" {
  type        = string
  description = "The Python runtime for the video processor Lambda function."
  default     = "python3.14"
}

variable "video_processor_lambda_architecture" {
  type        = string
  description = "The architecture for the video processor Lambda function."
  default     = "x86_64"
}

variable "video_processor_lambda_memory_size" {
  type        = number
  description = "The memory size in MB for the video processor Lambda function."
  default     = 1024
}

variable "video_processor_lambda_timeout" {
  type        = number
  description = "The timeout in seconds for the video processor Lambda function."
  default     = 300
}

variable "video_processor_lambda_ephemeral_storage" {
  type        = number
  description = "The ephemeral storage size in MB for the video processor Lambda function."
  default     = 3072
}

variable "video_processor_lambda_layers" {
  type        = list(string)
  description = "Optional Lambda Layer ARNs for the video processor (e.g., an FFmpeg layer)."
  default     = []
}

variable "price_class" {
  type        = string
  description = "The price class for the CloudFront distribution (PriceClass_All, PriceClass_200, or PriceClass_100)."
  default     = "PriceClass_100"
}
