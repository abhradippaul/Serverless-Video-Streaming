module "s3_bucket_for_video_storage" {
  source      = "./modules/video_storage_s3_bucket"
  bucket_name = "${var.video_storage_bucket_name}-${var.project_name}"
  tags        = var.tags
}

module "sqs_video_processing_queue" {
  source = "./modules/sqs_video_processing_queue"

  name                       = var.sqs_video_processing_queue_name
  delay_seconds              = var.sqs_delay_seconds
  max_message_size           = var.sqs_max_message_size
  message_retention_seconds  = var.sqs_message_retention_seconds
  receive_wait_time_seconds  = var.sqs_receive_wait_time_seconds
  visibility_timeout_seconds = var.sqs_visibility_timeout_seconds
  source_arn                 = module.s3_bucket_for_video_storage.s3_bucket_arn
  tags                       = var.tags
}

module "dynamodb_metadata" {
  source = "./modules/dynamodb"

  name      = var.metadata_dynamodb_table_name
  hash_key  = "user_id"
  range_key = "job_id"
  tags      = var.tags
}
