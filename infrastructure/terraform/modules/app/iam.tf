# One role per Amplify environment, written here rather than the CLI's PowerUserAccess role,
# so `FULL` permission mode (needed for AppSync and Transcribe, which have no typed
# integration) exposes only these statements.
resource "aws_iam_role" "environment" {
  for_each = local.environments

  name               = "${var.name}-amplify-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.trust[each.key].json
}

resource "aws_iam_role_policy" "environment" {
  for_each = local.environments

  name   = "app"
  role   = aws_iam_role.environment[each.key].id
  policy = data.aws_iam_policy_document.environment[each.key].json
}
