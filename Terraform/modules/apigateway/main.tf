# HTTP API
resource "aws_apigatewayv2_api" "this" {
  name          = var.api_name
  protocol_type = "HTTP"

  # cors_configuration {
  #   allow_origins = [
  #     "https://example.com"
  #   ]

  #   allow_methods = [
  #     "GET",
  #     "POST",
  #     "PUT",
  #     "DELETE",
  #     "OPTIONS"
  #   ]

  #   allow_headers = [
  #     "content-type",
  #     "authorization"
  #   ]

  #   max_age = 300
  # }

  tags = var.tags
}

# Lambda proxy integration
resource "aws_apigatewayv2_integration" "this" {
  api_id             = aws_apigatewayv2_api.this.id
  integration_type   = "AWS_PROXY"
  integration_method = "POST"
  integration_uri    = var.lambda_invoke_arn

  payload_format_version = "2.0"
}

# Catch-all route → Lambda integration
resource "aws_apigatewayv2_route" "this" {
  api_id    = aws_apigatewayv2_api.this.id
  route_key = var.route_key
  target    = "integrations/${aws_apigatewayv2_integration.this.id}"
}

# Auto-deploy stage
resource "aws_apigatewayv2_stage" "this" {
  api_id      = aws_apigatewayv2_api.this.id
  name        = var.stage_name
  auto_deploy = true

  tags = var.tags
}

# Grant API Gateway permission to invoke the Lambda function
resource "aws_lambda_permission" "apigw" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = var.lambda_function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.this.execution_arn}/*/*"
}
