module "media" {
  source   = "./modules/media"
  for_each = local.environments

  name                = each.value
  account_id          = data.aws_caller_identity.current.account_id
  upload_origins      = local.upload_origins[each.key]
  deletion_protection = var.deletion_protection
}

module "realtime" {
  source   = "./modules/realtime"
  for_each = local.environments

  name           = each.value
  signing_secret = random_password.signing_secret[each.key].result
}

module "app" {
  source = "./modules/app"

  name                       = local.name
  app_name                   = var.app_name
  region                     = var.aws_region
  account_id                 = data.aws_caller_identity.current.account_id
  repository_url             = var.repository_url
  translation_model          = var.translation_model
  max_backend_capacity_units = var.max_backend_capacity_units
  tags                       = local.tags

  environments = {
    for environment, name in local.environments : environment => {
      name                  = name
      bucket_arn            = module.media[environment].bucket_arn
      realtime_publish_arns = module.realtime[environment].publish_resource_arns
      variables = merge(
        {
          APP_URL           = local.app_url
          ENVIRONMENT       = environment
          REALTIME_HTTP_URL = module.realtime[environment].http_url
          REALTIME_WS_URL   = module.realtime[environment].ws_url
          REALTIME_REGION   = var.aws_region
          TRANSCRIBE_PREFIX = "${local.name}-${environment}"
          SHOWCASE_ENABLED  = tostring(var.showcase_enabled)
          DEMO_ENABLED      = tostring(var.demo_enabled)
          VITE_MEDIA_ORIGIN = "https://${module.media[environment].bucket_regional_domain_name}"
          VITE_REALTIME_URL = module.realtime[environment].ws_url
        },
        var.vapid_ssm_prefix == "" ? {} : {
          VAPID_PUBLIC_KEY = data.aws_ssm_parameter.vapid["public"].value
          VAPID_SUBJECT    = data.aws_ssm_parameter.vapid["subject"].value
        },
      )
    }
  }

  secrets = {
    for environment in keys(local.environments) : environment => merge(
      {
        MESSAGE_KEY    = random_bytes.message_key[environment].base64
        SIGNING_SECRET = random_password.signing_secret[environment].result
        SWEEP_SECRET   = random_password.sweep_secret[environment].result
      },
      var.vapid_ssm_prefix == "" ? {} : {
        VAPID_PRIVATE_KEY = data.aws_ssm_parameter.vapid["private"].value
      },
    )
  }
}

# Production only: preview deployment URLs change, and preview's pending work waits for use.
module "sweep" {
  source = "./modules/sweep"

  name         = local.name
  app_url      = local.app_url
  sweep_secret = random_password.sweep_secret["production"].result
  schedule     = var.sweep_schedule
}

check "environment_isolation" {
  assert {
    condition = (
      module.media["preview"].bucket_arn != module.media["production"].bucket_arn &&
      module.realtime["preview"].api_arn != module.realtime["production"].api_arn &&
      random_password.signing_secret["preview"].result != random_password.signing_secret["production"].result &&
      random_password.sweep_secret["preview"].result != random_password.sweep_secret["production"].result
    )
    error_message = "Preview and production must not share a bucket, live-update API or secret."
  }
}
