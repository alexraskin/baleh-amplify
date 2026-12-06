output "app_url" {
  value = local.app_url
}

output "app_arn" {
  value = module.app.app_arn
}

output "media_bucket" {
  value = module.media.bucket_name
}

output "realtime_ws_url" {
  value = module.realtime.ws_url
}

output "message_key_production" {
  description = "Back this up outside AWS: without it, stored messages can't be read."
  value       = random_bytes.message_key["production"].base64
  sensitive   = true
}
