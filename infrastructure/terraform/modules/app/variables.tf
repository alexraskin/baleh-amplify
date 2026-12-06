variable "name" {
  type = string
}

variable "app_name" {
  type = string
}

variable "region" {
  type = string
}

variable "account_id" {
  type = string
}

variable "repository_url" {
  type = string
}

variable "translation_model" {
  description = "Bedrock system-defined inference profile id, e.g. us.anthropic.claude-haiku-4-5-20251001-v1:0."
  type        = string
}

variable "max_backend_capacity_units" {
  type = number
}

variable "environments" {
  description = "Per Amplify environment (preview, production): its own resources and plaintext variables."
  type = map(object({
    name                  = string
    bucket_arn            = string
    realtime_publish_arns = list(string)
    variables             = map(string)
  }))

  validation {
    condition     = toset(keys(var.environments)) == toset(["preview", "production"])
    error_message = "environments must be exactly preview and production."
  }
}

variable "secrets" {
  description = "Sensitive environment variables per environment (preview, production)."
  type        = map(map(string))
  sensitive   = true
}

variable "tags" {
  type = map(string)
}
