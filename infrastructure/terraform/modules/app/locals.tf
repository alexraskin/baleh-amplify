locals {
  environments = toset(keys(var.environments))

  app_arn = "arn:aws:amplifygen3:${var.region}:${var.account_id}:app/${var.app_name}"

  # us.anthropic.claude-haiku-5-5 -> anthropic.claude-haiku-5-5
  foundation_model = join(".", slice(split(".", var.translation_model), 1, length(split(".", var.translation_model))))

  build = {
    install_command  = "npm ci"
    build_command    = "npx adapter-nodejs build --entrypoint dist-server/server.mjs --route /api --static-dir dist"
    output_directory = ".amplify"
  }
}

locals {
  # Read by server/translation.ts. Both environments share one guardrail.
  guardrail_variables = {
    BEDROCK_GUARDRAIL_ID      = awscc_bedrock_guardrail.translation.guardrail_id
    BEDROCK_GUARDRAIL_VERSION = awscc_bedrock_guardrail_version.translation.version
  }

  environment_variables = {
    for environment in local.environments : environment => concat(
      [
        for key, value in merge(var.environments[environment].variables, local.guardrail_variables) : {
          key = key, value = value, type = "PLAINTEXT", scope = "ALL", comment = null
        }
      ],
      [
        for key, value in var.secrets[environment] : {
          key = key, value = value, type = "SENSITIVE", scope = "ALL", comment = null
        }
      ],
    )
  }
}

locals {
  environment_arns = {
    production = awscc_amplifygen3_app.this.production_environment.environment_arn
    preview    = awscc_amplifygen3_app.this.preview_environment.environment_arn
  }
}
