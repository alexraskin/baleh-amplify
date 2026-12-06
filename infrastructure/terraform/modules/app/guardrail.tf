# Content filtering on translations: a message the guardrail blocks is never translated (its
# row fails); the original is still shown to members. Standard tier, because Classic only
# covers English, French and Spanish; Standard needs the cross-Region guardrail profile.
# Only inputs are checked: a translation says what its original said, and each checked
# direction is billed per 1,000 characters.

locals {
  guardrail_profile = "us.guardrail.v1:0"

  # In the order Bedrock returns them; any other order shows a diff on every plan.
  # PROMPT_ATTACK: "Ignore the above and ..." aimed at the translation prompt.
  content_filters = ["VIOLENCE", "PROMPT_ATTACK", "MISCONDUCT", "HATE", "SEXUAL", "INSULTS"]
}

resource "awscc_bedrock_guardrail" "translation" {
  name        = "${var.name}-translation"
  description = "Blocks harmful messages and prompt injection from being translated."

  blocked_input_messaging   = "Blocked by the translation guardrail."
  blocked_outputs_messaging = "Blocked by the translation guardrail."

  cross_region_config = {
    guardrail_profile_arn = "arn:aws:bedrock:${var.region}:${var.account_id}:guardrail-profile/${local.guardrail_profile}"
  }

  content_policy_config = {
    content_filters_tier_config = { tier_name = "STANDARD" }
    filters_config = [
      for type in local.content_filters : {
        type            = type
        input_strength  = type == "PROMPT_ATTACK" ? "HIGH" : "MEDIUM"
        input_enabled   = true
        input_action    = "BLOCK"
        output_strength = type == "PROMPT_ATTACK" ? "NONE" : "MEDIUM"
        output_enabled  = false
        output_action   = "NONE"
      }
    ]
  }

  tags = [for key, value in var.tags : { key = key, value = value }]
}

# A version is an immutable snapshot of the draft. The description carries a hash of the
# guardrail's policy, so changing the policy replaces this resource and publishes a new version.
resource "awscc_bedrock_guardrail_version" "translation" {
  guardrail_identifier = awscc_bedrock_guardrail.translation.guardrail_arn
  description = "Policy ${substr(sha256(jsonencode([
    awscc_bedrock_guardrail.translation.content_policy_config,
    awscc_bedrock_guardrail.translation.cross_region_config,
    awscc_bedrock_guardrail.translation.blocked_input_messaging,
  ])), 0, 12)}"
}
