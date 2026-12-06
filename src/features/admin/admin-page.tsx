import { ClipboardList, Flag, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link, NavLink } from "react-router";
import type { AdminUsage } from "@shared/admin";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Spinner } from "@/components/ui/spinner";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useI18n } from "@/lib/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";
import { useAdminAccess, useAdminAudit, useAdminUsage } from "./queries";

const sections = ["overview", "usage", "reports", "audit"] as const;
type Section = (typeof sections)[number];

export function AdminPage({ section = "overview" }: { section?: Section }) {
  const { t, format, locale } = useI18n();
  useDocumentTitle(t("admin.title"));
  const access = useAdminAccess();
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const [day, setDay] = useState(today);
  const [page, setPage] = useState(1);
  const usageScreen = section === "overview" || section === "usage";
  const usage = useAdminUsage(
    day,
    section === "usage" ? page : 1,
    access.data?.allowed === true && usageScreen,
  );
  const audit = useAdminAudit(access.data?.allowed === true && section === "audit");
  const query = usageScreen ? usage : audit;
  const denied =
    access.data?.allowed === false ||
    (query.error instanceof ApiError && [401, 403].includes(query.error.status));

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title={t("admin.title")} subtitle={t("admin.subtitle")} backTo="/rooms" />
      {access.isPending ? (
        <Loading />
      ) : denied ? (
        <EmptyState
          icon={ShieldCheck}
          title={t("admin.restricted")}
          description={t("admin.restrictedDescription")}
          action={
            <Link
              className="rounded-xl px-4 py-3 font-medium text-accent hover:bg-accent-soft"
              to="/settings"
            >
              {t("nav.settings")}
            </Link>
          }
        />
      ) : access.isError ? (
        <LoadError retry={() => void access.refetch()} />
      ) : (
        <div className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 md:py-8">
          <nav
            aria-label={t("admin.title")}
            className="grid grid-cols-2 gap-1 border-b border-border pb-3 sm:flex sm:flex-wrap"
          >
            {sections.map((item) => (
              <NavLink
                key={item}
                end
                to={item === "overview" ? "/admin" : `/admin/${item}`}
                className={({ isActive }) =>
                  cn(
                    "flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-medium",
                    isActive ? "bg-accent-soft text-accent" : "text-text hover:bg-surface-2",
                  )
                }
              >
                {t(`admin.${item}`)}
              </NavLink>
            ))}
          </nav>
          <p className="my-5 max-w-prose text-sm text-text/75">{t("admin.privacy")}</p>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <h2 className="w-full text-2xl font-semibold text-text sm:w-auto sm:flex-1">
              {t(`admin.${section}`)}
            </h2>
            {usageScreen ? (
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                {t("admin.day")}
                <input
                  type="date"
                  dir="ltr"
                  value={day}
                  max={today}
                  onChange={(event) => {
                    if (event.target.value) {
                      setDay(event.target.value);
                      setPage(1);
                    }
                  }}
                  className="min-h-11 rounded-xl border border-border bg-bg px-3 text-text"
                />
              </label>
            ) : null}
            {section !== "reports" && (
              <Button
                className="min-h-11"
                variant="secondary"
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                {t("admin.refresh")}
              </Button>
            )}
          </div>
          {section === "reports" ? (
            <EmptyState
              icon={Flag}
              title={t("admin.reportsPending")}
              description={t("admin.reportsDescription")}
            />
          ) : query.isPending ? (
            <Loading />
          ) : query.isError ? (
            <LoadError retry={() => void query.refetch()} />
          ) : section === "audit" ? (
            <>
              <p className="mb-5 text-sm text-text/75">{t("admin.auditDescription")}</p>
              {audit.data?.entries.length === 0 ? (
                <EmptyState
                  icon={ClipboardList}
                  title={t("admin.auditEmpty")}
                  description={t("admin.auditEmptyDescription")}
                />
              ) : (
                <ul className="divide-y divide-border border-y border-border">
                  {audit.data?.entries.map((entry) => (
                    <li key={entry.id} className="flex flex-wrap justify-between gap-3 py-4">
                      <div className="min-w-0">
                        <p className="font-medium">{t("admin.usageViewed", { day: entry.day })}</p>
                        <p className="mt-1 break-all text-sm text-text/75">
                          <bdi>{entry.actorId ?? t("admin.deletedAdmin")}</bdi>
                        </p>
                      </div>
                      <time className="text-sm text-text/75" dateTime={entry.createdAt}>
                        {new Intl.DateTimeFormat(locale, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        }).format(new Date(entry.createdAt))}
                      </time>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            usage.data && (
              <>
                {section === "overview" ? (
                  <>
                    <dl className="divide-y divide-border border-y border-border">
                      {(["users", "characters", "messages"] as const).map((metric) => (
                        <div key={metric} className="flex items-center justify-between gap-4 py-5">
                          <dt className="text-sm text-text">{t(`admin.${metric}`)}</dt>
                          <dd className="text-xl font-semibold tabular-nums">
                            {format.number(usage.data.totals[metric])}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <section className="mt-8 max-w-prose">
                      <h3 className="text-lg font-semibold">{t("admin.measurementTitle")}</h3>
                      <p className="mt-2 text-sm text-text/75">
                        {t("admin.measurementDescription")}
                      </p>
                      <p className="mt-3 text-sm text-text/75">
                        {t("admin.dailyLimits", usage.data.limits)}
                      </p>
                      <Link
                        to="/admin/usage"
                        className="mt-4 inline-flex min-h-11 items-center rounded-xl px-3 font-medium text-accent hover:bg-accent-soft"
                      >
                        {t("admin.viewUsage")}
                      </Link>
                    </section>
                  </>
                ) : (
                  <>
                    <p className="mb-5 max-w-prose text-sm text-text/75">
                      {t("admin.usageDescription")}
                    </p>
                    <UsageTable data={usage.data} />
                    <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                      <p className="text-sm text-text/75">
                        {t("admin.page", { page, count: usage.data.totals.users })}
                      </p>
                      <div className="flex gap-2">
                        <Button
                          className="min-h-11"
                          variant="secondary"
                          disabled={page === 1}
                          onClick={() => setPage(page - 1)}
                        >
                          {t("admin.previous")}
                        </Button>
                        <Button
                          className="min-h-11"
                          variant="secondary"
                          disabled={page * usage.data.pageSize >= usage.data.totals.users}
                          onClick={() => setPage(page + 1)}
                        >
                          {t("admin.next")}
                        </Button>
                      </div>
                    </div>
                  </>
                )}
              </>
            )
          )}
        </div>
      )}
    </div>
  );
}

function UsageTable({ data }: { data: AdminUsage }) {
  const { t, format } = useI18n();
  if (!data.users.length)
    return (
      <EmptyState
        icon={ClipboardList}
        title={t("admin.usageEmpty")}
        description={t("admin.usageEmptyDescription")}
      />
    );
  return (
    <section
      aria-label={t("admin.usage")}
      className="overflow-x-auto rounded-xl border border-border"
    >
      <table className="w-full min-w-xl text-start text-sm">
        <caption className="sr-only">{t("admin.usageDescription")}</caption>
        <thead className="bg-surface-2">
          <tr>
            {(["userId", "characters", "messages", "allowance"] as const).map((key) => (
              <th scope="col" key={key} className="px-4 py-3 text-start font-medium">
                {t(`admin.${key}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {data.users.map((user) => {
            const fraction = Math.max(
              user.characters / data.limits.characters,
              user.messages / data.limits.messages,
            );
            return (
              <tr key={user.userId}>
                <th scope="row" className="max-w-48 px-4 py-4 text-start font-normal break-all">
                  <bdi>{user.userId}</bdi>
                </th>
                <td className="px-4 py-4 tabular-nums">{format.number(user.characters)}</td>
                <td className="px-4 py-4 tabular-nums">{format.number(user.messages)}</td>
                <td
                  className={cn(
                    "px-4 py-4 font-medium tabular-nums",
                    fraction >= 0.8 && "text-danger",
                  )}
                >
                  {format.percent(fraction)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Loading() {
  const { t } = useI18n();
  return (
    <output className="flex justify-center gap-3 py-16">
      <Spinner />
      <span className="sr-only">{t("common.loading")}</span>
    </output>
  );
}

function LoadError({ retry }: { retry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-4 py-12">
      <p role="alert" className="text-sm text-danger">
        {t("admin.loadFailed")}
      </p>
      <Button className="min-h-11" variant="secondary" onClick={retry}>
        {t("common.tryAgain")}
      </Button>
    </div>
  );
}
