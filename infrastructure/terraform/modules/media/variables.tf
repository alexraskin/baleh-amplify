variable "name" {
  type = string
}

variable "account_id" {
  description = "Suffix that makes the bucket name globally unique."
  type        = string
}

variable "upload_origins" {
  description = "Browser origins allowed to PUT presigned uploads."
  type        = list(string)
}

variable "deletion_protection" {
  type = bool
}
