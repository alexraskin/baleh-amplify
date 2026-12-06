output "bucket_name" {
  value = module.bucket.s3_bucket_id
}

output "bucket_arn" {
  value = module.bucket.s3_bucket_arn
}

output "bucket_regional_domain_name" {
  value = module.bucket.s3_bucket_bucket_regional_domain_name
}
