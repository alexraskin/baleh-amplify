module "media" {
  source = "./modules/media"

  name                = local.name
  account_id          = data.aws_caller_identity.current.account_id
  upload_origins      = [local.app_url, "https://*.${var.app_name}.amplify.app"]
  deletion_protection = var.deletion_protection
}

module "realtime" {
  source = "./modules/realtime"

  name           = local.name
  signing_secret = random_password.signing_secret.result
}

module "app" {
  source = "./modules/app"

  name                       = local.name
  app_name                   = var.app_name
  region                     = var.aws_region
  account_id                 = data.aws_caller_identity.current.account_id
  repository_url             = var.repository_url
  bucket_arn                 = module.media.bucket_arn
  translation_model          = var.translation_model
  realtime_publish_arns      = module.realtime.publish_resource_arns
  max_backend_capacity_units = var.max_backend_capacity_units
  tags                       = local.tags

  variables = merge(
    {
      APP_URL           = local.app_url
      REALTIME_HTTP_URL = module.realtime.http_url
      REALTIME_WS_URL   = module.realtime.ws_url
      REALTIME_REGION   = var.aws_region
      VITE_MEDIA_ORIGIN = "https://${module.media.bucket_regional_domain_name}"
      VITE_REALTIME_URL = module.realtime.ws_url
    },
    var.vapid_ssm_prefix == "" ? {} : {
      VAPID_PUBLIC_KEY = data.aws_ssm_parameter.vapid["public"].value
      VAPID_SUBJECT    = data.aws_ssm_parameter.vapid["subject"].value
    },
  )

  secrets = {
    for environment in ["preview", "production"] : environment => merge(
      {
        MESSAGE_KEY    = random_bytes.message_key[environment].base64
        SIGNING_SECRET = random_password.signing_secret.result
        SWEEP_SECRET   = random_password.sweep_secret.result
      },
      var.vapid_ssm_prefix == "" ? {} : {
        VAPID_PRIVATE_KEY = data.aws_ssm_parameter.vapid["private"].value
      },
    )
  }
}

module "sweep" {
  source = "./modules/sweep"

  name         = local.name
  app_url      = local.app_url
  sweep_secret = random_password.sweep_secret.result
}
