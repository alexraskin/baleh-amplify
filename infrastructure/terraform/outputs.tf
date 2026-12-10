output "app_url" {
  value = local.app_url
}

output "app_arn" {
  value = module.app.app_arn
}

output "media_buckets" {
  value = { for environment, media in module.media : environment => media.bucket_name }
}

output "realtime_ws_urls" {
  value = { for environment, realtime in module.realtime : environment => realtime.ws_url }
}

output "message_key_production" {
  description = "Back this up outside AWS: without it, stored messages can't be read."
  value       = random_bytes.message_key["production"].base64
  sensitive   = true
}

output "sweep_secrets" {
  description = "Per environment: the secret for /api/internal/* (mise run demo:seed sends it)."
  value       = { for environment, secret in random_password.sweep_secret : environment => secret.result }
  sensitive   = true
}
