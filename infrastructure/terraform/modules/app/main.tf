# The Amplify Gen 3 app: static site + Node.js API (built from amplify.jsonc's deploy block),
# a managed Postgres backend per environment, and the environment variables the server reads.
resource "awscc_amplifygen3_app" "this" {
  app_name = var.app_name

  web     = { build_config = local.build }
  backend = { migrations_directory = "migrations" }

  source_config = var.repository_url == "" ? null : {
    git_hub_source = {
      repository_url    = var.repository_url
      production_branch = "main"
    }
  }

  production_environment = {
    environment_role_arn             = aws_iam_role.environment["production"].arn
    environment_role_permission_mode = "FULL"
    backend = {
      # Backup retention is left to the plan: the free Basic plan allows at most 1 day.
      database = { max_backend_capacity_units = var.max_backend_capacity_units }
    }
    environment_variables = local.environment_variables["production"]
  }

  preview_environment = {
    environment_role_arn             = aws_iam_role.environment["preview"].arn
    environment_role_permission_mode = "FULL"
    backend = {
      database = { max_backend_capacity_units = var.max_backend_capacity_units }
    }
    environment_variables = local.environment_variables["preview"]
  }

  tags = [for key, value in var.tags : { key = key, value = value }]

  depends_on = [aws_iam_role_policy.environment]
}

# First-party integrations: Amplify injects BUCKET_NAME/BUCKET_REGION and
# BEDROCK_REGION/BEDROCK_MODEL_ID into the environments they're connected to. Each environment
# gets its own media integration, connected only to it.
resource "awscc_amplifygen3_integration_configuration" "media" {
  for_each = var.environments

  integration_name    = "${each.value.name}-media"
  integration_type_id = "aws:s3:bucket"
  resource_configuration = {
    s3 = { bucket_arn = each.value.bucket_arn }
  }
}

resource "awscc_amplifygen3_integration_configuration" "translation" {
  integration_name    = "${var.name}-translation"
  integration_type_id = "aws:bedrock:model"
  resource_configuration = {
    bedrock = {
      region_name = var.region
      model_id    = var.translation_model
    }
  }

  depends_on = [aws_iam_role_policy_attachment.service]
}

resource "awscc_amplifygen3_integration_connection" "media" {
  for_each = local.environments

  integration_arn = awscc_amplifygen3_integration_configuration.media[each.key].integration_arn
  environment_arn = local.environment_arns[each.key]
}

# Bedrock grants model access only, so one integration serves both environments.
resource "awscc_amplifygen3_integration_connection" "translation" {
  for_each = local.environments

  integration_arn = awscc_amplifygen3_integration_configuration.translation.integration_arn
  environment_arn = local.environment_arns[each.key]
}
