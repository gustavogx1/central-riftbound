/**
 * Filtros da lista de eventos. Tudo vem da URL (?q=&tier=&min=&set=&status=&sort=&page=),
 * então qualquer combinação de filtros vira um link compartilhável.
 */

/** "important" = RQs, Regional Championships, Showdowns e qualquer evento com 128+ jogadores. */
export const EVENT_TIERS = ["all", "important", "championship", "main", "showdown", "side", "community"] as const;
export type EventTierFilter = (typeof EVENT_TIERS)[number];

export const EVENT_STATUSES = ["live", "upcoming", "complete"] as const;
export type EventStatusFilter = (typeof EVENT_STATUSES)[number];

export const EVENT_SORTS = ["recent", "players"] as const;
export type EventSort = (typeof EVENT_SORTS)[number];

export const MIN_PLAYER_OPTIONS = [32, 64, 128, 256, 512, 1000] as const;

export interface EventFilters {
  q?: string;
  tier: EventTierFilter;
  minPlayers?: number;
  set?: string;
  status?: EventStatusFilter;
  sort: EventSort;
  page: number;
}

type RawParams = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.trim() : undefined);
const pick = <T extends string>(options: readonly T[], v: string | undefined): T | undefined => (v && (options as readonly string[]).includes(v) ? (v as T) : undefined);

/** Lê a URL e descarta o que não for válido (valor desconhecido vira o padrão). */
export function parseEventFilters(sp: RawParams, sets: readonly string[]): EventFilters {
  const q = one(sp.q)?.slice(0, 80) || undefined;
  const min = Number(one(sp.min));
  return {
    q,
    tier: pick(EVENT_TIERS, one(sp.tier)) ?? "all",
    minPlayers: (MIN_PLAYER_OPTIONS as readonly number[]).includes(min) ? min : undefined,
    set: pick(sets, one(sp.set)),
    status: pick(EVENT_STATUSES, one(sp.status)),
    sort: pick(EVENT_SORTS, one(sp.sort)) ?? "recent",
    page: Math.max(1, Math.floor(Number(one(sp.page))) || 1),
  };
}

/** Filtros como query string, sem os valores padrão e sem a página (trocar filtro volta à página 1). */
export function eventFiltersQuery(f: EventFilters, override: Partial<EventFilters> = {}): Record<string, string> {
  const m = { ...f, ...override };
  const out: Record<string, string> = {};
  if (m.q) out.q = m.q;
  if (m.tier !== "all") out.tier = m.tier;
  if (m.minPlayers) out.min = String(m.minPlayers);
  if (m.set) out.set = m.set;
  if (m.status) out.status = m.status;
  if (m.sort !== "recent") out.sort = m.sort;
  return out;
}

export function hasActiveFilters(f: EventFilters): boolean {
  return Object.keys(eventFiltersQuery(f)).length > 0;
}
