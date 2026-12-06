data "aws_caller_identity" "current" {}

data "aws_ssm_parameter" "vapid" {
  for_each = var.vapid_ssm_prefix == "" ? toset([]) : toset(["public", "private", "subject"])
  name     = "${var.vapid_ssm_prefix}/${each.key}"
}
