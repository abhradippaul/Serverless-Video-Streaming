locals {
  source_dir = abspath(var.source_path)
}

# IAM role for Lambda execution
data "aws_iam_policy_document" "assume_role" {
  statement {
    effect = "Allow"

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }

    actions = ["sts:AssumeRole"]
  }
}

resource "aws_iam_role" "this" {
  name               = "${var.function_name}_execution_role"
  assume_role_policy = data.aws_iam_policy_document.assume_role.json

  tags = var.tags
}

resource "aws_iam_role_policy_attachment" "lambda_basic_execution" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_iam_policy_document" "lambda_s3" {
  statement {
    effect = "Allow"

    actions = [
      "s3:GetObject",
      "s3:PutObject"
    ]

    resources = ["${var.s3_bucket_arn}/*"]
  }

  statement {
    effect = "Allow"

    actions = [
      "s3:ListBucket"
    ]

    resources = [var.s3_bucket_arn]
  }
}

resource "aws_iam_role_policy" "lambda_s3" {
  name   = "${var.function_name}_s3_policy"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.lambda_s3.json
}

data "aws_iam_policy_document" "lambda_sqs" {
  statement {
    effect = "Allow"

    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes"
    ]

    resources = [var.sqs_queue_arn]
  }
}

resource "aws_iam_role_policy" "lambda_sqs" {
  name   = "${var.function_name}_sqs_policy"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.lambda_sqs.json
}

data "aws_iam_policy_document" "lambda_dynamodb" {
  statement {
    effect = "Allow"

    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem"
    ]

    resources = [var.dynamodb_table_arn]
  }
}

resource "aws_iam_role_policy" "lambda_dynamodb" {
  name   = "${var.function_name}_dynamodb_policy"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.lambda_dynamodb.json
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/aws/lambda/${var.function_name}"
  retention_in_days = var.log_retention_days

  tags = var.tags
}

# Build static FFmpeg Lambda Layer (placed in /opt/bin inside Lambda; ~172 MB unzipped, under 250 MB limit)
locals {
  ffmpeg_arch      = var.architecture == "arm64" ? "arm64" : "amd64"
  ffmpeg_btbn_arch = var.architecture == "arm64" ? "linuxarm64" : "linux64"
  ffmpeg_layer_zip = abspath("${path.module}/ffmpeg-layer-${local.ffmpeg_arch}.zip")
}

resource "terraform_data" "build_ffmpeg_layer" {
  triggers_replace = [local.ffmpeg_arch, "ffmpeg-only-v1"]

  provisioner "local-exec" {
    command = <<EOT
      set -e
      echo "==> Downloading static FFmpeg (${local.ffmpeg_arch}) for Lambda layer..."
      TMP_DIR=$(mktemp -d)
      trap 'rm -rf "$TMP_DIR"' EXIT
      curl -fsSL "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-${local.ffmpeg_btbn_arch}-gpl.tar.xz" -o "$TMP_DIR/ffmpeg.tar.xz"
      tar -xJf "$TMP_DIR/ffmpeg.tar.xz" -C "$TMP_DIR"
      mkdir -p "$TMP_DIR/layer/bin"
      cp "$TMP_DIR"/ffmpeg-*/bin/ffmpeg "$TMP_DIR/layer/bin/ffmpeg"
      chmod 755 "$TMP_DIR/layer/bin/ffmpeg"
      rm -f "${local.ffmpeg_layer_zip}"
      (cd "$TMP_DIR/layer" && zip -q -r "${local.ffmpeg_layer_zip}" bin)
    EOT
  }
}

resource "aws_s3_object" "ffmpeg_layer" {
  bucket     = var.s3_bucket_name
  key        = "lambda-layers/ffmpeg-${local.ffmpeg_arch}-v2.zip"
  source     = local.ffmpeg_layer_zip
  depends_on = [terraform_data.build_ffmpeg_layer]

  lifecycle {
    replace_triggered_by = [terraform_data.build_ffmpeg_layer]
  }

  tags = var.tags
}

resource "aws_lambda_layer_version" "ffmpeg" {
  layer_name               = "${var.function_name}-ffmpeg"
  s3_bucket                = aws_s3_object.ffmpeg_layer.bucket
  s3_key                   = aws_s3_object.ffmpeg_layer.key
  compatible_architectures = [var.architecture]
  compatible_runtimes      = [var.runtime]

  lifecycle {
    replace_triggered_by = [aws_s3_object.ffmpeg_layer]
  }
}

# Package the Python worker into a zip archive
data "archive_file" "this" {
  type        = "zip"
  source_dir  = local.source_dir
  output_path = "${path.module}/function.zip"
  excludes    = ["__pycache__", "*.pyc", ".pytest_cache", "function.zip"]
}

# Lambda function
resource "aws_lambda_function" "this" {
  filename         = data.archive_file.this.output_path
  function_name    = var.function_name
  role             = aws_iam_role.this.arn
  handler          = var.handler
  runtime          = var.runtime
  source_code_hash = data.archive_file.this.output_base64sha256
  architectures    = [var.architecture]
  memory_size      = var.memory_size
  timeout          = var.timeout
  layers           = concat([aws_lambda_layer_version.ffmpeg.arn], var.layers)

  ephemeral_storage {
    size = var.ephemeral_storage
  }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "INFO"
  }

  environment {
    variables = var.environment_variables
  }

  depends_on = [
    aws_cloudwatch_log_group.this,
    aws_iam_role_policy_attachment.lambda_basic_execution,
    aws_iam_role_policy.lambda_s3,
    aws_iam_role_policy.lambda_sqs,
    aws_iam_role_policy.lambda_dynamodb
  ]

  tags = var.tags
}

# Trigger Lambda from SQS with partial batch failure reporting
resource "aws_lambda_event_source_mapping" "sqs_trigger" {
  event_source_arn        = var.sqs_queue_arn
  function_name           = aws_lambda_function.this.arn
  batch_size              = var.sqs_batch_size
  function_response_types = ["ReportBatchItemFailures"]

  depends_on = [aws_iam_role_policy.lambda_sqs]
}
