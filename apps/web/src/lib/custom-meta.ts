import {
  MIN_ENTRIES,
  TOP_FRACTION,
  computePower,
  conversionRate,
  shrunkConversion,
  shrunkWinRate,
  wilson,
  winRate,
  type Placement,
} from "@cr/core";
import type { LegendInfo, LegendStatRow } from "./queries";

export const MAX_CUSTOM_EVENTS = 100;

/** Lê ?events=1,2,3 (aceita ids negativos do TopDeck), sem duplicados. */
export function parseEventIds(raw: string | string[] | undefined): number[] {
  const text = Array.isArray(raw) ? raw.join(",") : raw;
  if (!text) return [];
  const seen = new Set<number>();
  for (const part of text.split(",")) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n !== 0 && !seen.has(n)) {
      seen.add(n);
      if (seen.size >= MAX_CUSTOM_EVENTS) break;
    }
  }
  return [...seen];
}

export interface CustomMatchAgg {
  legend: string;
  wins: number;
  losses: number;
  draws: number;
}

export interface CustomMatchupAgg {
  legend: string;
  opponent: string;
  wins: number;
  losses: number;
  draws: number;
}

export interface CustomEntry {
  eventId: number;
  legend: string;
  rank: number;
  fieldSize: number;
}

/**
 * Calcula poder, tier, win rate e conversão para um conjunto arbitrário de eventos,
 * usando as mesmas fórmulas de @cr/core que o recálculo diário.
 */
export function computeCustomMeta(opts: {
  eventCount: number;
  matchRows: CustomMatchAgg[];
  matchupRows: CustomMatchupAgg[];
  entries: CustomEntry[];
  legends: Map<string, LegendInfo>;
}) {
  const { eventCount, matchRows, matchupRows, entries, legends } = opts;
  const byLegend = new Map<string, { wins: number; losses: number; draws: number }>();
  for (const r of matchRows) byLegend.set(r.legend, { wins: r.wins, losses: r.losses, draws: r.draws });

  const entriesBy = new Map<string, { pilots: number; events: Set<number>; expected: number }>();
  for (const e of entries) {
    const s = entriesBy.get(e.legend) ?? { pilots: 0, events: new Set<number>(), expected: 0 };
    s.pilots++;
    s.events.add(e.eventId);
    s.expected += Math.max(1, Math.floor(e.fieldSize * TOP_FRACTION)) / e.fieldSize;
    entriesBy.set(e.legend, s);
  }

  const totalEntries = entries.length;
  // Quando o usuário escolhe 1 evento ou poucos jogadores, relaxa o piso para não deixar o gráfico vazio.
  const minEntries = eventCount <= 1 ? 1 : totalEntries >= 160 ? MIN_ENTRIES : Math.max(1, Math.floor(totalEntries / 20));
  const eligible = [...entriesBy.entries()]
    .filter(([slug, s]) => s.pilots >= minEntries && legends.has(slug))
    .map(([slug]) => slug);

  const placements: Placement[] = entries.map((e) => ({
    eventId: String(e.eventId),
    legend: e.legend,
    rank: e.rank,
    fieldSize: e.fieldSize,
  }));
  const conv = conversionRate(placements, TOP_FRACTION);

  const base = eligible.map((slug) => {
    const r = byLegend.get(slug) ?? { wins: 0, losses: 0, draws: 0 };
    const s = entriesBy.get(slug)!;
    const c = conv.get(slug) ?? { hits: 0 };
    return {
      slug,
      r,
      s,
      hits: c.hits,
      shrunkWr: shrunkWinRate(r),
      shrunkConv: shrunkConversion(c.hits, s.expected, 20, TOP_FRACTION),
    };
  });

  const power = computePower(base.map((b) => ({ id: b.slug, shrunkWinRate: b.shrunkWr, conversion: b.shrunkConv })));
  const now = new Date();
  const stats: LegendStatRow[] = base
    .map((b) => {
      const info = legends.get(b.slug)!;
      const n = b.r.wins + b.r.losses;
      const w = wilson(b.r.wins, n);
      const p = power.get(b.slug)!;
      return {
        scope: "custom",
        legend: b.slug,
        pilots: b.s.pilots,
        events: b.s.events.size,
        wins: b.r.wins,
        losses: b.r.losses,
        draws: b.r.draws,
        share: totalEntries ? b.s.pilots / totalEntries : 0,
        winRate: winRate(b.r),
        wilsonLow: n ? w.low : null,
        wilsonHigh: n ? w.high : null,
        shrunkWinRate: b.shrunkWr,
        conversion: b.shrunkConv,
        topCutHits: b.hits,
        power: p.power,
        tier: p.tier,
        computedAt: now,
        slug: info.slug,
        champion: info.champion,
        title: info.title,
        domains: info.domains,
        cardId: info.cardId,
        prevPower: null,
      };
    })
    .sort((a, b) => b.power - a.power || b.shrunkWinRate - a.shrunkWinRate);

  const eligibleSet = new Set(eligible);
  const matchups = matchupRows
    .filter((m) => eligibleSet.has(m.legend) && eligibleSet.has(m.opponent))
    .map((m) => ({ scope: "custom", ...m }));

  return { stats, matchups };
}
