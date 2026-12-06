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

variable "bucket_arn" {
  type = string
}

variable "translation_model" {
  description = "Bedrock system-defined inference profile id, e.g. us.anthropic.claude-haiku-5-5."
  type        = string
}

variable "realtime_publish_arns" {
  type = list(string)
}

variable "max_backend_capacity_units" {
  type = number
}

variable "variables" {
  description = "Plaintext environment variables, the same in every environment."
  type        = map(string)
}

variable "secrets" {
  description = "Sensitive environment variables per environment (preview, production)."
  type        = map(map(string))
  sensitive   = true
}

variable "tags" {
  type = map(string)
}
