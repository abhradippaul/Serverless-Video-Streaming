output "s3_bucket_name" {
  value = module.s3_bucket_for_video_storage.s3_bucket_name
}

output "api_endpoint" {
  value = module.api_gateway.api_endpoint
}

output "frontend_url" {
  value = module.s3_bucket_for_frontend_storage.website_endpoint
}

output "video_processor_lambda_name" {
  value = module.lambda_video_processor.lambda_function_name
}

# output "cloudfront_distribution_id" {
#   value = module.cloudfront_media.distribution_id
# }

# output "cloudfront_domain_name" {
#   value = module.cloudfront_media.distribution_domain_name
# }
