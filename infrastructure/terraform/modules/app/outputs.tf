output "app_arn" {
  value = awscc_amplifygen3_app.this.app_arn
}

output "environment_role_arns" {
  value = { for key, role in aws_iam_role.environment : key => role.arn }
}
