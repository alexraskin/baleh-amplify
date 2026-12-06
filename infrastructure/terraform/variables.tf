variable "environment" {
  description = "Deployment target. One Amplify app holds both its preview and production environments."
  type        = string

  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "environment must be dev or prod."
  }
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "app_name" {
  description = "Amplify app name; the site is served at https://<app_name>.amplify.app."
  type        = string
}

variable "repository_url" {
  description = "GitHub repository Amplify builds from (pushes to main deploy production). Empty: deploy with the CLI."
  type        = string
  default     = ""
}

variable "translation_model" {
  description = "Bedrock system-defined inference profile id used for translations."
  type        = string
  default     = "us.anthropic.claude-haiku-4-5-20251001-v1:0"
}

variable "max_backend_capacity_units" {
  description = "Upper bound on each environment's Postgres capacity (BCUs)."
  type        = number
  default     = 1
}

variable "vapid_ssm_prefix" {
  description = "SSM path holding VAPID push keys (public, private, subject). Empty: browser push off."
  type        = string
  default     = ""
}

variable "deletion_protection" {
  description = "Keep the media bucket and message key from being destroyed."
  type        = bool
  default     = true
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "preview_upload_origins" {
  description = "Origins allowed to upload to the preview bucket (preview deployment URLs)."
  type        = list(string)
  default     = ["https://*.amplify.app"]
}
