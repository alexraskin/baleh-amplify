# Live updates: an AppSync Events API with one channel per user (/users/<id>). Browsers
# subscribe through the Lambda authorizer; the app's server publishes with IAM.
resource "aws_appsync_api" "this" {
  name = var.name

  event_config {
    auth_provider {
      auth_type = "AWS_LAMBDA"
      lambda_authorizer_config {
        authorizer_uri = aws_lambda_function.authorizer.arn
        # The decision depends on the channel, not just the token, so it is never cached.
        authorizer_result_ttl_in_seconds = 0
      }
    }
    auth_provider {
      auth_type = "AWS_IAM"
    }

    connection_auth_mode {
      auth_type = "AWS_LAMBDA"
    }
    default_publish_auth_mode {
      auth_type = "AWS_IAM"
    }
    default_subscribe_auth_mode {
      auth_type = "AWS_LAMBDA"
    }
  }
}

resource "aws_appsync_channel_namespace" "users" {
  api_id = aws_appsync_api.this.api_id
  name   = "users"

  publish_auth_mode {
    auth_type = "AWS_IAM"
  }
  subscribe_auth_mode {
    auth_type = "AWS_LAMBDA"
  }
}

# Hand-written rather than terraform-aws-modules/lambda: one dependency-free file, no build.
data "archive_file" "authorizer" {
  type        = "zip"
  source_file = "${path.module}/authorizer/index.mjs"
  output_path = "${path.module}/.build/authorizer.zip"
}

resource "aws_iam_role" "authorizer" {
  name               = "${var.name}-realtime-authorizer"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "authorizer_logs" {
  role       = aws_iam_role.authorizer.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_cloudwatch_log_group" "authorizer" {
  name              = "/aws/lambda/${var.name}-realtime-authorizer"
  retention_in_days = 14
}

resource "aws_lambda_function" "authorizer" {
  function_name    = "${var.name}-realtime-authorizer"
  role             = aws_iam_role.authorizer.arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.authorizer.output_path
  source_code_hash = data.archive_file.authorizer.output_base64sha256
  timeout          = 3
  memory_size      = 128

  environment {
    variables = { SIGNING_SECRET = var.signing_secret }
  }

  depends_on = [aws_cloudwatch_log_group.authorizer]
}

resource "aws_lambda_permission" "appsync" {
  statement_id  = "AllowAppSyncEvents"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.authorizer.function_name
  principal     = "appsync.amazonaws.com"
  source_arn    = aws_appsync_api.this.api_arn
}
