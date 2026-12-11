environment = "prod"
aws_region  = "us-east-1"
app_name    = "baleh"
app_host    = "baleh-u2uj8a.amplify.app" # assigned by Amplify on first deploy; "baleh" stays reserved after deletion

# Until judging: fewer idle runs. Voice transcripts can take up to an hour.
sweep_schedule = "rate(5 minutes)"
showcase_enabled = true
demo_enabled = false