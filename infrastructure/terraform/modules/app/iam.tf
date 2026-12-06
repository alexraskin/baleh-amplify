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

# The account-wide role Amplify assumes to set up some integrations (Bedrock). The console
# creates it on first use; here it's code, so a fresh account works. The name is fixed by Amplify.
resource "aws_iam_role" "service" {
  name               = "AmplifyGen3ServiceRole"
  path               = "/service-role/"
  description        = "Allows AWS Amplify Gen 3 to call AWS services on your behalf."
  assume_role_policy = data.aws_iam_policy_document.service_trust.json
}

resource "aws_iam_role_policy_attachment" "service" {
  role       = aws_iam_role.service.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmplifyGen3ServiceRolePolicy"
}
