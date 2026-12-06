variable "name" {
  type = string
}

variable "app_url" {
  description = "The production site, e.g. https://baleh.amplify.app."
  type        = string
}

variable "sweep_secret" {
  type      = string
  sensitive = true
}

variable "schedule" {
  type    = string
  default = "rate(5 minutes)"
}
