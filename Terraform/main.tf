module "s3_bucket_for_video_storage" {
  source                         = "./modules/video_storage_s3_bucket"
  bucket_name                    = "${var.video_storage_bucket_name}-${var.project_name}"
  sqs_video_processing_queue_arn = module.sqs_video_processing_queue.sqs_queue_arn
  tags                           = var.tags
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

module "lambda_backend" {
  source = "./modules/lambda_backend"

  function_name      = var.video_streaming_backend_lambda_name
  source_path        = var.backend_source_path
  handler            = var.backend_lambda_handler
  runtime            = var.backend_lambda_runtime
  architecture       = var.backend_lambda_architecture
  memory_size        = var.backend_lambda_memory_size
  timeout            = var.backend_lambda_timeout
  s3_bucket_arn      = module.s3_bucket_for_video_storage.s3_bucket_arn
  dynamodb_table_arn = module.dynamodb_metadata.table_arn

  environment_variables = {
    NODE_ENV                 = "production"
    DYNAMODB_TABLE_NAME      = module.dynamodb_metadata.table_name
    PRESIGNED_URL_EXPIRES_IN = 300
    S3_BUCKET_NAME           = module.s3_bucket_for_video_storage.s3_bucket_name
  }

  tags = var.tags
}

module "api_gateway" {
  source = "./modules/apigateway"

  api_name             = var.api_name
  lambda_invoke_arn    = module.lambda_backend.lambda_invoke_arn
  lambda_function_name = module.lambda_backend.lambda_function_name
  stage_name           = var.stage_name
  route_key            = var.route_key

  tags = var.tags
}

module "s3_bucket_for_frontend_storage" {
  source      = "./modules/frontend_s3_bucket"
  bucket_name = var.s3_bucket_for_frontend_storage
  aws_profile = var.aws_profile
  api_url     = module.api_gateway.api_endpoint
  tags        = var.tags
}

module "lambda_video_processor" {
  source = "./modules/lambda_video_processor"

  function_name      = var.video_processor_lambda_name
  source_path        = var.video_processor_source_path
  handler            = var.video_processor_lambda_handler
  runtime            = var.video_processor_lambda_runtime
  architecture       = var.video_processor_lambda_architecture
  memory_size        = var.video_processor_lambda_memory_size
  timeout            = var.video_processor_lambda_timeout
  ephemeral_storage  = var.video_processor_lambda_ephemeral_storage
  layers             = var.video_processor_lambda_layers
  s3_bucket_arn      = module.s3_bucket_for_video_storage.s3_bucket_arn
  s3_bucket_name     = module.s3_bucket_for_video_storage.s3_bucket_name
  sqs_queue_arn      = module.sqs_video_processing_queue.sqs_queue_arn
  dynamodb_table_arn = module.dynamodb_metadata.table_arn

  environment_variables = {
    S3_BUCKET_NAME      = module.s3_bucket_for_video_storage.s3_bucket_name
    DEST_BUCKET_NAME    = module.s3_bucket_for_video_storage.s3_bucket_name
    DYNAMODB_TABLE_NAME = module.dynamodb_metadata.table_name
    SOURCE_PREFIX       = "raw/"
    DEST_PREFIX         = "hls/"
    FFMPEG_PRESET       = "veryfast"
    HLS_SEGMENT_TIME    = "2"
  }

  tags = var.tags
}

# module "cloudfront_media" {
#   source = "./modules/cloudfront"

#   oac_name                           = "${var.project_name}-oac"
#   static_bucket_regional_domain_name = module.s3_bucket_for_frontend_storage.bucket_regional_domain_name
#   static_bucket_origin_id            = module.s3_bucket_for_frontend_storage.bucket_origin_id
#   media_bucket_regional_domain_name  = module.s3_bucket_for_video_storage.bucket_regional_domain_name
#   media_bucket_origin_id             = module.s3_bucket_for_video_storage.bucket_origin_id
#   comment                            = "CloudFront distribution for ${var.project_name}"
#   price_class                        = var.price_class

#   tags = var.tags
# }
