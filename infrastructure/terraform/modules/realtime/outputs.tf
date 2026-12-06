output "api_arn" {
  value = aws_appsync_api.this.api_arn
}

output "http_url" {
  description = "Publish endpoint (POST, SigV4)."
  value       = "https://${aws_appsync_api.this.dns.HTTP}/event"
}

output "ws_url" {
  description = "Browser WebSocket endpoint."
  value       = "wss://${aws_appsync_api.this.dns.REALTIME}/event/realtime"
}

output "publish_resource_arns" {
  description = "Resources appsync:EventPublish needs."
  value = [
    aws_appsync_api.this.api_arn,
    "${aws_appsync_api.this.api_arn}/channelNamespace/${aws_appsync_channel_namespace.users.name}",
  ]
}
