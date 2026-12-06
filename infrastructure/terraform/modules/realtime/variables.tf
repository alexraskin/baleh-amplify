variable "name" {
  type = string
}

variable "signing_secret" {
  description = "HMAC key shared with the app's server, which mints the tokens."
  type        = string
  sensitive   = true
}
