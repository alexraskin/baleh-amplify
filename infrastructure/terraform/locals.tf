locals {
  tags = merge(var.tags, {
    Project     = "baleh"
    Environment = var.environment
    ManagedBy   = "terraform"
  })
  name = "baleh-${var.environment}"

  app_url = "https://${var.app_name}.amplify.app"
}
