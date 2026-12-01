import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { LegendAvatar } from "@/components/LegendAvatar";
import { Pagination } from "@/components/Pagination";
import { Link } from "@/i18n/navigation";
import { EVENT_SORTS, EVENT_STATUSES, EVENT_TIERS, MIN_PLAYER_OPTIONS, eventFiltersQuery, hasActiveFilters, parseEventFilters, type EventStatusFilter, type EventTierFilter } from "@/lib/event-filters";
import { eventStatusKey, eventTag } from "@/lib/event-tag";
import { makeFormat } from "@/lib/format";
import { getLegendsBySlugs, METAGAMES, searchEvents } from "@/lib/queries";

export const revalidate = 120;
const PAGE_SIZE = 30;

export async function generateMetadata({ params }: PageProps<"/[locale]/events">): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Events" });
  return { title: t("title"), description: t("lead") };
}

export default async function EventsPage({ params, searchParams }: PageProps<"/[locale]/events">) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("Events");
  const tc = await getTranslations("Common");
  const ts = await getTranslations("Sets");
  const f = makeFormat(locale);
  const filters = parseEventFilters(await searchParams, METAGAMES);
  const { rows: events, total } = await searchEvents({ ...filters, pageSize: PAGE_SIZE });
  const legends = await getLegendsBySlugs(events.map((e) => e.winnerLegend).filter((x): x is string => Boolean(x)));

  const pill = (active: boolean) =>
    `rounded-full border px-3 py-1 text-sm transition ${active ? "border-accent bg-surface-2 text-text" : "border-border text-muted hover:bg-surface hover:text-text"}`;
  const tierLabel = (k: EventTierFilter) => (k === "all" ? t("filterAll") : k === "important" ? t("filterImportant") : t(k));
  const statusLabel = (s: EventStatusFilter) => (s === "live" ? t("live") : s === "upcoming" ? t("statusUpcoming") : t("statusComplete"));
  const select = "w-full rounded-md border border-border bg-surface px-2 py-2";

  return (
    <div className="mx-auto max-w-6xl px-4 py-10">
      <h1 className="font-display text-3xl font-bold md:text-4xl">{t("title")}</h1>
      <p className="mt-3 max-w-3xl text-muted">{t("lead")}</p>

      <div className="mt-6 flex flex-wrap items-center gap-2" role="group" aria-label={t("tierLabel")}>
        {EVENT_TIERS.map((k) => (
          <Link key={k} href={{ pathname: "/events", query: eventFiltersQuery(filters, { tier: k }) }} className={pill(k === filters.tier)} aria-current={k === filters.tier ? "true" : undefined}>
            {tierLabel(k)}
          </Link>
        ))}
      </div>

      <form method="get" className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
        {filters.tier !== "all" && <input type="hidden" name="tier" value={filters.tier} />}
        <label className="text-sm">
          <span className="sr-only">{tc("search")}</span>
          <input name="q" defaultValue={filters.q} placeholder={t("searchPlaceholder")} className="w-full rounded-md border border-border bg-surface px-3 py-2" />
        </label>
        <label className="text-sm">
          <span className="sr-only">{t("minPlayers")}</span>
          <select name="min" defaultValue={filters.minPlayers ? String(filters.minPlayers) : ""} className={select}>
            <option value="">{t("minPlayersAny")}</option>
            {MIN_PLAYER_OPTIONS.map((n) => (
              <option key={n} value={n}>{t("minPlayersN", { n: f.num(n) })}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="sr-only">{tc("set")}</span>
          <select name="set" defaultValue={filters.set ?? ""} className={select}>
            <option value="">{ts("all")}</option>
            {METAGAMES.map((m) => (
              <option key={m} value={m}>{ts(m)}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="sr-only">{t("statusLabel")}</span>
          <select name="status" defaultValue={filters.status ?? ""} className={select}>
            <option value="">{t("statusAny")}</option>
            {EVENT_STATUSES.map((s) => (
              <option key={s} value={s}>{statusLabel(s)}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="sr-only">{t("sortLabel")}</span>
          <select name="sort" defaultValue={filters.sort} className={select}>
            {EVENT_SORTS.map((s) => (
              <option key={s} value={s}>{s === "players" ? t("sortPlayers") : t("sortRecent")}</option>
            ))}
          </select>
        </label>
        <button className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink">{tc("search")}</button>
      </form>

      <p className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted">
        <span>{t("results", { count: total })}</span>
        {hasActiveFilters(filters) && (
          <Link href="/events" className="underline decoration-dotted underline-offset-4 hover:text-text">{t("clearFilters")}</Link>
        )}
      </p>

      {events.length === 0 ? (
        <p className="mt-6 rounded-xl border border-border bg-surface p-6 text-muted">{hasActiveFilters(filters) ? t("noResults") : tc("noData")}</p>
      ) : (
        <ul className="mt-4 divide-y divide-border overflow-hidden rounded-xl border border-border">
          {events.map((e) => {
            const tag = eventTag(e.kind, e.name);
            const live = e.live && e.status !== "complete";
            const status = eventStatusKey(e.status);
            const w = e.status === "complete" && e.winnerLegend ? legends.get(e.winnerLegend) : undefined;
            return (
              <li key={e.id}>
                <Link href={`/events/${e.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-surface px-4 py-3 transition hover:bg-surface-2">
                  <span className="w-28 shrink-0 text-sm tabular-nums text-muted">{f.date(e.startsAt)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{e.name}</span>
                    <span className="mt-0.5 flex flex-wrap gap-2 text-xs text-muted">
                      {live ? (
                        <span className="rounded bg-live px-1.5 py-px font-semibold text-bg">{t("live")}</span>
                      ) : status && status !== "statusComplete" ? (
                        <span className="rounded border border-border px-1.5 py-px">{t(status)}</span>
                      ) : null}
                      <span className={`rounded px-1.5 py-px ${tag === "championship" ? "bg-text text-bg" : tag === "main" ? "bg-accent text-accent-ink" : tag === "showdown" ? "bg-accent-2 text-bg" : "bg-surface-2"}`}>{t(tag)}</span>
                      {e.metagame && <span>{ts(e.metagame as "all")}</span>}
                      {e.playerCount > 0 && <span>{f.num(e.playerCount)} {tc("players").toLowerCase()}</span>}
                      {e.address && <span className="max-w-full truncate">{e.address}</span>}
                    </span>
                  </span>
                  {w && (
                    <span className="flex items-center gap-2 text-sm">
                      <span className="text-xs text-muted">{t("winner")}</span>
                      <LegendAvatar cardId={w.cardId} champion={w.champion} domains={w.domains} size={28} />
                      <span>
                        <span className="block font-medium">{e.winnerHidden ? tc("hiddenPlayer") : e.winnerName}</span>
                        <span className="block text-xs text-muted">{w.champion}</span>
                      </span>
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <Pagination pathname="/events" query={eventFiltersQuery(filters)} page={filters.page} total={total} pageSize={PAGE_SIZE} />
    </div>
  );
}
