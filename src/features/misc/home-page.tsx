import { Languages, Mic, UserPlus, type LucideIcon } from "lucide-react";
import { Link } from "react-router";

import { Logo } from "@/components/brand/logo";
import { LanguageMenu, ThemeToggle } from "@/components/layout/auth-layout";
import { brand } from "@/config/brand";
import { languageCodes, languages, type LanguageCode } from "@/config/i18n";
import { useAppConfig } from "@/features/profile/queries";
import { cn } from "@/lib/cn";
import { catalogs, useI18n } from "@/lib/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";
import type { MessageKey } from "@/locales/en";

const features: { icon: LucideIcon; title: MessageKey; body: MessageKey }[] = [
  { icon: Languages, title: "home.translateTitle", body: "home.translateBody" },
  { icon: Mic, title: "home.voiceTitle", body: "home.voiceBody" },
  { icon: UserPlus, title: "home.roomsTitle", body: "home.roomsBody" },
];

export function HomePage() {
  const { t } = useI18n();
  useDocumentTitle();
  const config = useAppConfig();

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-4">
        <Logo />
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <LanguageMenu />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-16 px-4 py-12 sm:py-20">
        <section className="grid items-center gap-12 lg:grid-cols-2">
          <div className="flex flex-col items-center gap-6 text-center lg:items-start lg:text-start">
            <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
              {t("brand.tagline")}
            </h1>
            <p className="max-w-md text-lg text-text-muted">{t("home.intro")}</p>
            <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              <Link
                to="/login"
                className="inline-flex h-12 items-center justify-center rounded-xl bg-accent px-6 font-medium text-on-accent hover:bg-accent-hover"
              >
                {t("auth.signIn")}
              </Link>
              {config.data?.signUpEnabled && (
                <Link
                  to="/register"
                  className="inline-flex h-12 items-center justify-center rounded-xl border border-border bg-surface px-6 font-medium text-text hover:bg-surface-2"
                >
                  {t("auth.createAnAccount")}
                </Link>
              )}
            </div>
          </div>
          <DemoConversation />
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          {features.map(({ icon: Icon, title, body }) => (
            <div
              key={title}
              className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-5"
            >
              <span className="inline-flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <h2 className="font-semibold">{t(title)}</h2>
              <p className="text-sm text-text-muted">{t(body)}</p>
            </div>
          ))}
        </section>

        <section className="flex flex-col items-center gap-3">
          <h2 className="text-sm text-text-muted">{t("home.languages")}</h2>
          <ul className="flex flex-wrap justify-center gap-2">
            {languageCodes.map((code) => (
              <li
                key={code}
                lang={code}
                className="rounded-full border border-border bg-surface px-3 py-1 text-sm"
              >
                {languages[code].nativeLabel}
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="mx-auto flex w-full max-w-5xl flex-wrap justify-center gap-x-6 px-4 py-6">
        {(["privacy", "terms", "support"] as const).map((page) => (
          <Link
            key={page}
            to={`/${page}`}
            className="inline-flex min-h-11 items-center text-sm text-text-muted hover:text-text"
          >
            {t(`${page}.title`)}
          </Link>
        ))}
        <a
          href={brand.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center text-sm text-text-muted hover:text-text"
        >
          {t("home.openSource")}
        </a>
      </footer>
    </div>
  );
}

/**
 * Two bubbles as the reader sees them, each with the other side's text underneath.
 * The other side writes Persian (Spanish for Persian readers); both come from the catalogs.
 */
function DemoConversation() {
  const { t, language, format } = useI18n();
  const other: LanguageCode = language === "fa" ? "es" : "fa";
  const theirs = catalogs[other].messages;

  return (
    <figure
      aria-label={t("home.demoLabel")}
      className="flex flex-col gap-4 rounded-3xl border border-border bg-surface p-4 shadow-soft sm:p-6"
    >
      <DemoBubble
        side="in"
        text={t("home.demoIncoming")}
        other={theirs["home.demoIncoming"] as string}
        otherLanguage={other}
        hint={t("chat.translatedFrom", { language: format.language(other) })}
      />
      <DemoBubble
        side="out"
        text={t("home.demoOutgoing")}
        other={theirs["home.demoOutgoing"] as string}
        otherLanguage={other}
      />
    </figure>
  );
}

function DemoBubble({
  side,
  text,
  other,
  otherLanguage,
  hint,
}: {
  side: "in" | "out";
  text: string;
  other: string;
  otherLanguage: LanguageCode;
  hint?: string;
}) {
  const incoming = side === "in";
  return (
    <div
      className={cn(
        "flex max-w-[85%] flex-col gap-1.5",
        incoming ? "items-start self-start" : "items-end self-end",
      )}
    >
      <p
        className={cn(
          "rounded-bubble px-4 py-2.5",
          incoming ? "rounded-ss-md bg-bubble-in" : "rounded-se-md bg-bubble-out",
        )}
      >
        {text}
      </p>
      <p title={hint} className="flex items-center gap-1.5 px-1 text-sm text-text-muted">
        <Languages className="size-3.5 shrink-0" aria-hidden="true" />
        <bdi lang={otherLanguage} dir={languages[otherLanguage].dir}>
          {other}
        </bdi>
      </p>
    </div>
  );
}
