# Amplify runs nothing on a timer, so EventBridge calls the API's sweep route on a schedule:
# translations and transcriptions their request didn't finish, orphaned uploads, pruning.
resource "aws_cloudwatch_event_connection" "this" {
  name               = "${var.name}-sweep"
  authorization_type = "API_KEY"

  auth_parameters {
    api_key {
      key   = "X-Sweep-Secret"
      value = var.sweep_secret
    }
  }
}

resource "aws_cloudwatch_event_api_destination" "this" {
  name                             = "${var.name}-sweep"
  connection_arn                   = aws_cloudwatch_event_connection.this.arn
  invocation_endpoint              = "${var.app_url}/api/internal/sweep"
  http_method                      = "POST"
  invocation_rate_limit_per_second = 1
}

resource "aws_cloudwatch_event_rule" "this" {
  name                = "${var.name}-sweep"
  schedule_expression = var.schedule
}

resource "aws_cloudwatch_event_target" "this" {
  rule     = aws_cloudwatch_event_rule.this.name
  arn      = aws_cloudwatch_event_api_destination.this.arn
  role_arn = aws_iam_role.this.arn

  # A missed run is harmless: the next one picks up where it left off.
  retry_policy {
    maximum_retry_attempts       = 0
    maximum_event_age_in_seconds = 60
  }
}

resource "aws_iam_role" "this" {
  name               = "${var.name}-sweep"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy" "this" {
  name   = "invoke"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.invoke.json
}
