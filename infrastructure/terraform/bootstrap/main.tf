# State for every root in this repo, in the baleh account (one object per root and environment).
module "state_bucket" {
  source  = "terraform-aws-modules/s3-bucket/aws"
  version = "~> 5.0"

  bucket = "baleh-tfstate-${data.aws_caller_identity.current.account_id}"

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true

  control_object_ownership = true
  object_ownership         = "BucketOwnerEnforced"

  attach_deny_insecure_transport_policy = true

  versioning = { enabled = true }

  server_side_encryption_configuration = {
    rule = {
      apply_server_side_encryption_by_default = { sse_algorithm = "AES256" }
    }
  }

  lifecycle_rule = [{
    id                                     = "old-state-versions"
    status                                 = "Enabled"
    filter                                 = {}
    noncurrent_version_expiration          = { noncurrent_days = 90 }
    abort_incomplete_multipart_upload_days = 1
  }]
}
