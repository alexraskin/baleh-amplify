# Private media bucket. Browsers upload with presigned PUTs (hence CORS) and read everything
# back through the API's member-checked routes; nothing is public.
module "bucket" {
  source  = "terraform-aws-modules/s3-bucket/aws"
  version = "~> 5.0"

  bucket        = "${var.name}-media-${var.account_id}"
  force_destroy = !var.deletion_protection

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true

  control_object_ownership = true
  object_ownership         = "BucketOwnerEnforced"

  attach_deny_insecure_transport_policy = true

  server_side_encryption_configuration = {
    rule = {
      apply_server_side_encryption_by_default = { sse_algorithm = "AES256" }
    }
  }

  cors_rule = [{
    allowed_methods = ["PUT"]
    allowed_origins = var.upload_origins
    allowed_headers = ["content-type"]
    max_age_seconds = 3000
  }]

  lifecycle_rule = [
    {
      # Staged uploads are copied out once verified; anything left is abandoned. The API's
      # sweep removes them sooner, this is the backstop.
      id         = "abandoned-uploads"
      status     = "Enabled"
      filter     = { prefix = "uploads/" }
      expiration = { days = 2 }
    },
    {
      id                                     = "incomplete-multipart"
      status                                 = "Enabled"
      filter                                 = {}
      abort_incomplete_multipart_upload_days = 1
    },
  ]
}
