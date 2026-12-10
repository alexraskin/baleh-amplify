import { useState, type SubmitEvent } from "react";
import { useSearchParams } from "react-router";

import type { DemoCredentials } from "@shared/demo.ts";
import { signInSchema } from "@shared/profile.ts";

import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { Input } from "@/components/ui/input";
import { useAppConfig } from "@/features/profile/queries";
import { apiFetch } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { useI18n } from "@/lib/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";

import { AuthCard } from "./auth-card";
import { TwoFactorForm } from "./two-factor-form";
import { useFormErrors } from "./use-form-errors";

export function LoginPage() {
  const { t, error: localizeError, language } = useI18n();
  const config = useAppConfig();
  const [, setParams] = useSearchParams();
  useDocumentTitle(t("auth.signIn"));
  const { isPending } = authClient.useSession();
  const { errors, validate } = useFormErrors(signInSchema);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);
  const [opening, setOpening] = useState<"visitor" | "showcase" | null>(null);

  /** Asks the API for demo credentials and signs in with them (server/demo.ts). */
  async function openDemo(kind: "visitor" | "showcase") {
    if (isPending || submitting || opening) return;
    setFormError(null);
    setOpening(kind);
    try {
      const credentials = await apiFetch<DemoCredentials>(
        kind === "visitor" ? "/demo" : "/demo/showcase",
        { method: "POST", json: kind === "visitor" ? { language } : {} },
      );
      // A `next` from another account's session (e.g. the showcase's room) isn't this one's.
      setParams({}, { replace: true });
      const { error } = await authClient.signIn.email(credentials);
      if (error) setFormError(t("auth.signInFailed"));
    } catch (error) {
      setFormError(localizeError(error instanceof Error ? error.message : String(error)));
    } finally {
      setOpening(null);
    }
  }
  const demos = [
    config.data?.demoEnabled && {
      kind: "visitor" as const,
      label: t("auth.tryDemo"),
      hint: t("auth.tryDemoHint"),
    },
    config.data?.showcaseEnabled && {
      kind: "showcase" as const,
      label: t("auth.viewSample"),
      hint: t("auth.viewSampleHint"),
    },
  ].filter((demo) => demo !== false && demo !== undefined);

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
        <Button
          type="submit"
          size="lg"
          className="mt-2"
          disabled={submitting || isPending || opening !== null}
        >
          {submitting ? t("auth.signingIn") : t("auth.signIn")}
        </Button>
      </form>
      {demos.length > 0 && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3 text-xs text-text-muted" aria-hidden="true">
            <span className="h-px flex-1 bg-border" />
            {t("auth.demoDivider")}
            <span className="h-px flex-1 bg-border" />
          </div>
          {demos.map((demo) => (
            <div key={demo.kind} className="flex flex-col gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="lg"
                disabled={submitting || isPending || opening !== null}
                onClick={() => void openDemo(demo.kind)}
              >
                {opening === demo.kind ? t("auth.openingDemo") : demo.label}
              </Button>
              <p className="text-center text-xs text-text-muted">{demo.hint}</p>
            </div>
          ))}
        </div>
      )}
    </AuthCard>
  );
}
