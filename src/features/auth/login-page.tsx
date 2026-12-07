import { useState, type SubmitEvent } from "react";

import { signInSchema } from "@shared/profile.ts";

import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { useI18n } from "@/lib/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";

import { AuthCard } from "./auth-card";
import { TwoFactorForm } from "./two-factor-form";
import { useFormErrors } from "./use-form-errors";

export function LoginPage() {
  const { t } = useI18n();
  useDocumentTitle(t("auth.signIn"));
  const { isPending } = authClient.useSession();
  const { errors, validate } = useFormErrors(signInSchema);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || submitting) return;
    setFormError(null);
    const values = validate(Object.fromEntries(new FormData(event.currentTarget)));
    if (!values) return;

    setSubmitting(true);
    const { data, error } = await authClient.signIn.email(values);
    setSubmitting(false);

    if (error) {
      setFormError(error.status === 401 ? t("auth.signInMismatch") : t("auth.signInFailed"));
      return;
    }
    if (data?.twoFactorRedirect) {
      setNeedsCode(true);
      return;
    }
    // RedirectIfAuthenticated navigates once the session refresh completes.
  }

  if (needsCode) {
    return (
      <AuthCard title={t("auth.twoFactorTitle")}>
        <TwoFactorForm />
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t("auth.welcomeBack")} description={t("auth.signInDescription")}>
      <form className="flex flex-col gap-4" onSubmit={onSubmit} noValidate>
        <FormMessage>{formError}</FormMessage>
        <Input
          label={t("common.email")}
          name="email"
          type="email"
          autoComplete="email"
          placeholder={t("common.emailPlaceholder")}
          dir="ltr"
          error={errors.email}
          required
        />
        <Input
          label={t("common.password")}
          name="password"
          type="password"
          autoComplete="current-password"
          error={errors.password}
          required
        />
        <Button type="submit" size="lg" className="mt-2" disabled={submitting || isPending}>
          {submitting ? t("auth.signingIn") : t("auth.signIn")}
        </Button>
      </form>
    </AuthCard>
  );
}
