# Generated once per environment and kept in state (encrypted S3). MESSAGE_KEY encrypts every
# stored message: losing it loses them, so keep a copy outside AWS
# (`terraform output -raw message_key_production`).
resource "random_bytes" "message_key" {
  for_each = local.environments
  length   = 32

  lifecycle {
    prevent_destroy = true
  }
}

resource "random_password" "signing_secret" {
  for_each = local.environments
  length   = 48
  special  = false
}

resource "random_password" "sweep_secret" {
  for_each = local.environments
  length   = 48
  special  = false
}
