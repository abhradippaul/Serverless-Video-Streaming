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
