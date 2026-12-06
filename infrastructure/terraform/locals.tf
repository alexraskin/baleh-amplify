locals {
  tags = merge(var.tags, {
    Project     = "baleh"
    Environment = var.environment
    ManagedBy   = "terraform"
  })
  name = "baleh-${var.environment}"

  app_url = "https://${var.app_name}.amplify.app"

  # The app's two Amplify environments. Each gets its own bucket, live-update API, secrets and
  # grants, so a preview deployment can't reach production data or users.
  environments = {
    production = local.name
    preview    = "${local.name}-preview"
  }

  upload_origins = {
    production = [local.app_url]
    # Preview URLs are generated per deployment. The presigned URL is the authorization; CORS
    # only decides which pages may read the PUT's response.
    preview = var.preview_upload_origins
  }
}
