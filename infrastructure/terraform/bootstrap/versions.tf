terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # Lives in the bucket it creates: first apply with local state, then `init -migrate-state`.
  backend "s3" {
    bucket       = "baleh-tfstate-509144673443"
    key          = "baleh-amplify/bootstrap/terraform.tfstate"
    region       = "us-east-1"
    use_lockfile = true
    encrypt      = true
  }
}
