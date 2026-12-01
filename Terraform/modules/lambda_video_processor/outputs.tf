output "lambda_function_name" {
  value       = aws_lambda_function.this.function_name
  description = "The name of the video processor Lambda function."
}

output "lambda_function_arn" {
  value       = aws_lambda_function.this.arn
  description = "The ARN of the video processor Lambda function."
}

output "event_source_mapping_uuid" {
  value       = aws_lambda_event_source_mapping.sqs_trigger.uuid
  description = "The UUID of the SQS event source mapping."
}
