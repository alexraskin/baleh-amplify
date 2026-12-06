data "aws_iam_policy_document" "trust" {
  for_each = local.environments

  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["amplifygen3.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [var.account_id]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceArn"
      values   = ["${local.app_arn}/environment/${each.key}"]
    }
  }
}

data "aws_iam_policy_document" "environment" {
  for_each = local.environments

  statement {
    sid     = "PushLogs"
    actions = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = [
      "arn:aws:logs:${var.region}:${var.account_id}:log-group:/aws/amplifygen3/${var.app_name}/build:log-stream:*",
      "arn:aws:logs:${var.region}:${var.account_id}:log-group:/aws/amplifygen3/${var.app_name}/${each.key}/runtime-logs.local:log-stream:*",
    ]
  }

  statement {
    sid     = "CreateLogGroups"
    actions = ["logs:CreateLogGroup"]
    resources = [
      "arn:aws:logs:${var.region}:${var.account_id}:log-group:/aws/amplifygen3/${var.app_name}/build:*",
      "arn:aws:logs:${var.region}:${var.account_id}:log-group:/aws/amplifygen3/${var.app_name}/${each.key}/runtime-logs.local:*",
    ]
  }

  statement {
    sid       = "CacheInvalidation"
    actions   = ["amplifygen3:StartCacheRevalidation", "amplifygen3:ResetCache"]
    resources = ["${local.app_arn}/environment/${each.key}/deployment/*"]
  }

  statement {
    sid       = "BackendConnect"
    actions   = ["amplifygen3:Connect"]
    resources = ["${local.app_arn}/environment/${each.key}/branch/*"]
    condition {
      test     = "StringEquals"
      variable = "aws:ResourceAccount"
      values   = [var.account_id]
    }
  }

  statement {
    sid       = "BackendDatabaseToken"
    actions   = ["signin:CreateOAuth2Token"]
    resources = ["arn:aws:signin:${var.region}:${var.account_id}:service-principal/amplifygen3.amazonaws.com"]
  }

  statement {
    sid       = "MediaObjects"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${var.environments[each.key].bucket_arn}/*"]
  }

  statement {
    sid       = "MediaList"
    actions   = ["s3:ListBucket"]
    resources = [var.environments[each.key].bucket_arn]
  }

  statement {
    sid     = "Translate"
    actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = [
      "arn:aws:bedrock:${var.region}:${var.account_id}:inference-profile/${var.translation_model}",
      # A cross-Region profile routes to the model in any of its Regions.
      "arn:aws:bedrock:*::foundation-model/${local.foundation_model}*",
    ]
  }

  statement {
    sid     = "FilterTranslations"
    actions = ["bedrock:ApplyGuardrail"]
    resources = [
      awscc_bedrock_guardrail.translation.guardrail_arn,
      # The Standard tier runs in any Region of its cross-Region profile.
      "arn:aws:bedrock:*:${var.account_id}:guardrail-profile/${local.guardrail_profile}",
    ]
  }

  statement {
    sid       = "TranscribeVoice"
    actions   = ["transcribe:StartTranscriptionJob", "transcribe:GetTranscriptionJob"]
    resources = ["arn:aws:transcribe:${var.region}:${var.account_id}:transcription-job/${var.environments[each.key].variables.TRANSCRIBE_PREFIX}-*"]
  }

  statement {
    sid       = "PublishLiveUpdates"
    actions   = ["appsync:EventPublish"]
    resources = var.environments[each.key].realtime_publish_arns
  }
}

data "aws_iam_policy_document" "service_trust" {
  statement {
    sid     = "AmplifyGen3PrincipalAccess"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["amplifygen3.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [var.account_id]
    }
  }
}
