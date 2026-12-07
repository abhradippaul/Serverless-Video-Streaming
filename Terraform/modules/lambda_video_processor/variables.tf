variable "function_name" {
  type        = string
  description = "The name of the video processor Lambda function."
}

variable "source_path" {
  type        = string
  description = "The path to the Python video processor source directory."
}

variable "handler" {
  type        = string
  description = "The handler of the Lambda function."
  default     = "main.lambda_handler"
}

variable "runtime" {
  type        = string
  description = "The Python runtime of the Lambda function."
  default     = "python3.13"
}

variable "architecture" {
  type        = string
  description = "The architecture of the Lambda function (arm64 or x86_64)."
  default     = "arm64"
}

variable "memory_size" {
  type        = number
  description = "The memory size of the Lambda function in MB."
  default     = 2048
}

variable "timeout" {
  type        = number
  description = "The timeout of the Lambda function in seconds."
  default     = 300
}

variable "ephemeral_storage" {
  type        = number
  description = "The ephemeral storage size (/tmp) of the Lambda function in MB."
  default     = 2048
}

variable "layers" {
  type        = list(string)
  description = "Optional list of Lambda Layer ARNs (e.g., an FFmpeg layer)."
  default     = []
}

variable "environment_variables" {
  type        = map(string)
  description = "The environment variables of the Lambda function."
  default     = {}
}

variable "tags" {
  type        = map(string)
  description = "Tags to apply to resources."
  default     = {}
}

variable "log_retention_days" {
  type        = number
  description = "The number of days to retain CloudWatch logs."
  default     = 14
}

variable "s3_bucket_arn" {
  type        = string
  description = "The ARN of the S3 bucket for raw and processed video storage."
}

variable "s3_bucket_name" {
  type        = string
  description = "The name of the S3 bucket used to stage the FFmpeg Lambda layer."
}

variable "sqs_queue_arn" {
  type        = string
  description = "The ARN of the SQS queue triggering the video processor."
}

variable "sqs_batch_size" {
  type        = number
  description = "Maximum number of SQS records per Lambda invocation."
  default     = 1
}

variable "dynamodb_table_arn" {
  type        = string
  description = "The ARN of the DynamoDB metadata table."
}
