import { Link } from "react-router";

import { Card } from "@/components/ui/card";
import { brand } from "@/config/brand";
import { useI18n } from "@/lib/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";
import type { MessageKey } from "@/locales/en";

type Section = [label: MessageKey, body: MessageKey];

const groups: [title: MessageKey, sections: Section[]][] = [
  [
    "privacy.title",
    [
      ["privacy.storeLabel", "privacy.storeBody"],
      ["privacy.encryptionLabel", "privacy.encryptionBody"],
      ["privacy.accessLabel", "privacy.accessBody"],
      ["privacy.translationLabel", "privacy.translationBody"],
      ["privacy.cookiesLabel", "privacy.cookiesBody"],
      ["privacy.deletingLabel", "privacy.deletingBody"],
    ],
  ],
  [
    "terms.title",
    [
      ["terms.useLabel", "terms.useBody"],
      ["terms.contentLabel", "terms.contentBody"],
      ["terms.translationLabel", "terms.translationBody"],
      ["terms.limitsLabel", "terms.limitsBody"],
      ["terms.warrantyLabel", "terms.warrantyBody"],
      ["terms.changesLabel", "terms.changesBody"],
    ],
  ],
];

/** Privacy and terms on one page; `/terms` redirects here. */
export function PrivacyPage() {
  const { t } = useI18n();
  useDocumentTitle(t("legal.title"));

  return (
    <Card className="flex flex-col gap-4 p-6 text-sm text-text-muted sm:p-8">
      <h1 className="text-xl font-semibold text-text">{t("legal.title")}</h1>
      {groups.map(([title, sections]) => (
        <section key={title} className="flex flex-col gap-4">
          <h2 className="mt-2 text-base font-semibold text-text">{t(title)}</h2>
          {sections.map(([label, body]) => (
            <p key={label}>
              <strong className="text-text">{t(label)}</strong> {t(body, { name: brand.name })}
            </p>
          ))}
        </section>
      ))}
      <p>
        <strong className="text-text">{t("privacy.contactLabel")}</strong>{" "}
        <a
          href={`mailto:${brand.supportEmail}`}
          dir="ltr"
          className="font-medium text-accent hover:text-accent-hover"
        >
          {brand.supportEmail}
        </a>
      </p>
      <Link to="/" className="font-medium text-accent hover:text-accent-hover">
        {t("common.back")}
      </Link>
    </Card>
  );
}
