import { Link } from "react-router";

import { Card } from "@/components/ui/card";
import { brand } from "@/config/brand";
import { useI18n } from "@/lib/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";
import type { MessageKey } from "@/locales/en";

const paragraphs: MessageKey[] = [
  "about.why",
  "about.imessage",
  "about.whatsapp",
  "about.models",
  "about.how",
  "about.closing",
];

export function AboutPage() {
  const { t } = useI18n();
  useDocumentTitle(t("about.title"));

  return (
    <Card className="flex flex-col gap-4 p-6 text-sm text-text-muted sm:p-8">
      <h1 className="text-xl font-semibold text-text">{t("about.greeting")}</h1>
      {paragraphs.map((key) => (
        <p key={key}>{t(key, { name: brand.name })}</p>
      ))}
      <a
        href={`mailto:${brand.supportEmail}`}
        dir="ltr"
        className="self-start font-medium text-accent hover:text-accent-hover"
      >
        {brand.supportEmail}
      </a>
      <Link to="/" className="font-medium text-accent hover:text-accent-hover">
        {t("common.back")}
      </Link>
    </Card>
  );
}
