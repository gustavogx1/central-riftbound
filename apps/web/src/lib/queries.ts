import "server-only";
import { and, asc, desc, eq, getTableColumns, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { bestOfByLegend, MIN_BEST_OF_PILOTS } from "@cr/core";
import { schema } from "@cr/db";
import type { PoolCard } from "@cr/core";
import { getDb } from "./db";
import type { EventSort, EventStatusFilter, EventTierFilter } from "./event-filters";
import { computeCustomMeta, type CustomEntry, type CustomMatchAgg, type CustomMatchupAgg } from "./custom-meta";

/** Nome que o site mostra: o nick da inscrição mais recente, ou o nome da UVS. */
const shownName = sql<string>`coalesce(${schema.player.nick}, ${schema.player.name})`;

export const METAGAMES = ["RAD", "VEN", "UNL", "SFD", "OGN"] as const;
export type Kind = "main" | "showdown" | "all";

export interface LegendInfo {
  slug: string;
  champion: string;
  title: string;
  domains: string[];
  cardId: string;
}

export async function getLegends(): Promise<LegendInfo[]> {
  const db = getDb();
  if (!db) return [];
  return db
    .select({ slug: schema.legend.slug, champion: schema.legend.champion, title: schema.legend.title, domains: schema.legend.domains, cardId: schema.legend.cardId })
    .from(schema.legend)
    .orderBy(asc(schema.legend.champion), asc(schema.legend.title));
}

/** Escopos com estatística calculada ("RAD:showdown", "all:main"...). */
export async function getStatScopes(): Promise<Set<string>> {
  const db = getDb();
  if (!db) return new Set();
  const rows = await db.selectDistinct({ scope: schema.legendStats.scope }).from(schema.legendStats);
  return new Set(rows.map((r) => r.scope));
}

export type LegendStatRow = typeof schema.legendStats.$inferSelect & LegendInfo & { prevPower: number | null };

export async function getLegendStats(scope: string): Promise<LegendStatRow[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db
    .select({
      stats: schema.legendStats,
      champion: schema.legend.champion,
      title: schema.legend.title,
      domains: schema.legend.domains,
      cardId: schema.legend.cardId,
    })
    .from(schema.legendStats)
    .innerJoin(schema.legend, eq(schema.legend.slug, schema.legendStats.legend))
    .where(eq(schema.legendStats.scope, scope))
    .orderBy(desc(schema.legendStats.power), desc(schema.legendStats.shrunkWinRate));

  // Poder no snapshot anterior (para a tendência "subiu / caiu").
  const prev = await db.execute(sql`
    select distinct on (legend) legend, power from power_snapshot
    where scope = ${scope} and taken_at < (select max(taken_at) from power_snapshot where scope = ${scope})
    order by legend, taken_at desc
  `);
  const prevBy = new Map((prev as unknown as { legend: string; power: number }[]).map((p) => [p.legend, p.power]));
  return rows.map((r) => ({ ...r.stats, slug: r.stats.legend, champion: r.champion, title: r.title, domains: r.domains, cardId: r.cardId, prevPower: prevBy.get(r.stats.legend) ?? null }));
}

export async function getScopeTotals(scope: string) {
  const db = getDb();
  if (!db) return { events: 0, matches: 0, lastEvent: null as Date | null };
  const [meta, kind] = scope.split(":") as [string, Kind];
  const where: SQL[] = [];
  if (meta !== "all") where.push(eq(schema.event.metagame, meta));
  if (kind !== "all") where.push(eq(schema.event.kind, kind));
  const [row] = await db
    .select({
      events: sql<number>`count(distinct ${schema.event.id})::int`,
      matches: sql<number>`count(${schema.match.id})::int`,
      lastEvent: sql<Date | null>`max(${schema.event.startsAt})`,
    })
    .from(schema.event)
    .leftJoin(schema.match, and(eq(schema.match.eventId, schema.event.id), eq(schema.match.isBye, false)))
    .where(where.length ? and(...where) : undefined);
  return { events: row?.events ?? 0, matches: row?.matches ?? 0, lastEvent: row?.lastEvent ? new Date(row.lastEvent) : null };
}

export interface EventOptionRow {
  id: number;
  name: string;
  kind: string;
  startsAt: string;
  playerCount: number;
  metagame: string | null;
}

/** Eventos encerrados ou em andamento disponíveis para seleção no Meta. */
export async function getEventOptions(limit = 300): Promise<EventOptionRow[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db.execute(sql`
    select e.id, e.name, e.kind, e.starts_at as "startsAt", e.player_count as "playerCount", e.metagame
    from event e
    where exists (select 1 from match m where m.event_id = e.id and not m.is_bye and m.status = 'COMPLETE')
    order by e.starts_at desc, e.player_count desc
    limit ${limit}
  `);
  return rows as unknown as EventOptionRow[];
}

/** Calcula estatísticas do Meta e matchups apenas para os eventos escolhidos. */
export async function getCustomMeta(eventIds: number[]) {
  const db = getDb();
  if (!db || eventIds.length === 0) {
    return {
      stats: [] as LegendStatRow[],
      matchups: [] as { scope: string; legend: string; opponent: string; wins: number; losses: number; draws: number }[],
      totals: { events: 0, matches: 0, lastEvent: null as Date | null },
      metagame: null as string | null,
    };
  }
  const idList = sql.join(eventIds.map((id) => sql`${id}`), sql`, `);
  const [matchRows, matchupRows, entries, totalsRows, legendsList] = await Promise.all([
    db.execute(sql`
      with sides as (
        select m.legend1 as legend, m.legend2 as opp, m.winner_id = m.player1_id as won, m.is_draw
        from match m
        where m.event_id in (${idList}) and not m.is_bye and m.status = 'COMPLETE' and m.player2_id is not null
        union all
        select m.legend2, m.legend1, m.winner_id = m.player2_id, m.is_draw
        from match m
        where m.event_id in (${idList}) and not m.is_bye and m.status = 'COMPLETE' and m.player2_id is not null
      )
      select legend,
        count(*) filter (where not is_draw and won)::int as wins,
        count(*) filter (where not is_draw and not won)::int as losses,
        count(*) filter (where is_draw)::int as draws
      from sides
      where legend is not null and opp is not null and legend <> opp
      group by legend
    `) as unknown as Promise<CustomMatchAgg[]>,
    db.execute(sql`
      with sides as (
        select m.legend1 as legend, m.legend2 as opp, m.winner_id = m.player1_id as won, m.is_draw
        from match m
        where m.event_id in (${idList}) and not m.is_bye and m.status = 'COMPLETE' and m.player2_id is not null
        union all
        select m.legend2, m.legend1, m.winner_id = m.player2_id, m.is_draw
        from match m
        where m.event_id in (${idList}) and not m.is_bye and m.status = 'COMPLETE' and m.player2_id is not null
      )
      select legend, opp as opponent,
        count(*) filter (where not is_draw and won)::int as wins,
        count(*) filter (where not is_draw and not won)::int as losses,
        count(*) filter (where is_draw)::int as draws
      from sides
      where legend is not null and opp is not null and legend <> opp
      group by legend, opp
    `) as unknown as Promise<CustomMatchupAgg[]>,
    db.execute(sql`
      with first_phase as (
        select distinct on (event_id) event_id, phase_id
        from event_round
        where event_id in (${idList})
        order by event_id, phase_order
      ), final_round as (
        select r.event_id, max(r.id) as round_id
        from event_round r join first_phase f on f.phase_id = r.phase_id
        where exists (select 1 from standing s where s.round_id = r.id)
        group by r.event_id
      )
      select s.event_id as "eventId", s.legend, s.rank,
             count(*) over (partition by s.round_id)::int as "fieldSize"
      from standing s
      join final_round fr on fr.round_id = s.round_id
      where s.legend is not null
    `) as unknown as Promise<CustomEntry[]>,
    db.execute(sql`
      select count(distinct e.id)::int as events,
             count(m.id)::int as matches,
             max(e.starts_at) as "lastEvent",
             case when count(distinct e.metagame) = 1 then min(e.metagame) else null end as metagame
      from event e
      left join match m on m.event_id = e.id and not m.is_bye and m.status = 'COMPLETE'
      where e.id in (${idList})
    `) as unknown as Promise<{ events: number; matches: number; lastEvent: string | Date | null; metagame: string | null }[]>,
    getLegends(),
  ]);
  const legends = new Map(legendsList.map((l) => [l.slug, l]));
  const { stats, matchups } = computeCustomMeta({
    eventCount: totalsRows[0]?.events ?? eventIds.length,
    matchRows,
    matchupRows,
    entries,
    legends,
  });
  const t = totalsRows[0];
  return {
    stats,
    matchups,
    totals: {
      events: t?.events ?? 0,
      matches: t?.matches ?? 0,
      lastEvent: t?.lastEvent ? new Date(t.lastEvent) : null,
    },
    metagame: t?.metagame ?? null,
  };
}

export async function getMatchups(scope: string, legend?: string) {
  const db = getDb();
  if (!db) return [];
  return db
    .select()
    .from(schema.matchupStats)
    .where(legend ? and(eq(schema.matchupStats.scope, scope), eq(schema.matchupStats.legend, legend)) : eq(schema.matchupStats.scope, scope));
}

export async function getLegend(slug: string): Promise<LegendInfo | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db
    .select({ slug: schema.legend.slug, champion: schema.legend.champion, title: schema.legend.title, domains: schema.legend.domains, cardId: schema.legend.cardId })
    .from(schema.legend)
    .where(eq(schema.legend.slug, slug));
  return row ?? null;
}

export async function getLegendCard(cardId: string) {
  const db = getDb();
  if (!db) return null;
  const [row] = await db.select().from(schema.card).where(eq(schema.card.id, cardId));
  return row ?? null;
}

export async function getTopPilots(scope: string, legend: string, limit = 20) {
  const db = getDb();
  if (!db) return [];
  return db
    .select({ stats: schema.pilotStats, name: shownName, hidden: schema.player.hidden, country: schema.player.countryCode })
    .from(schema.pilotStats)
    .innerJoin(schema.player, eq(schema.player.id, schema.pilotStats.playerId))
    .where(and(eq(schema.pilotStats.scope, scope), eq(schema.pilotStats.legend, legend)))
    .orderBy(desc(schema.pilotStats.score))
    .limit(limit);
}

export interface EventListRow {
  id: number;
  name: string;
  kind: string;
  startsAt: string;
  playerCount: number;
  metagame: string | null;
  status: string;
  address: string | null;
  winnerLegend: string | null;
  winnerName: string | null;
  winnerHidden: boolean | null;
  live: boolean;
}

export interface SearchEventsOptions {
  q?: string;
  tier?: EventTierFilter;
  minPlayers?: number;
  set?: string;
  status?: EventStatusFilter;
  sort?: EventSort;
  page?: number;
  pageSize?: number;
}

export async function searchEvents(opts: SearchEventsOptions = {}): Promise<{ rows: EventListRow[]; total: number }> {
  const db = getDb();
  if (!db) return { rows: [], total: 0 };
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.max(1, Math.min(100, opts.pageSize ?? 30));
  const conds: SQL[] = [];
  if (opts.q) {
    const like = `%${opts.q}%`;
    conds.push(sql`(e.name ilike ${like} or coalesce(e.address, '') ilike ${like})`);
  }
  if (opts.tier === "important") {
    conds.push(sql`(e.kind in ('main', 'showdown') or e.player_count >= 128)`);
  } else if (opts.tier === "championship") {
    conds.push(sql`(e.kind = 'main' and e.name ~* 'regional championship')`);
  } else if (opts.tier && opts.tier !== "all") {
    conds.push(sql`e.kind = ${opts.tier}`);
  }
  if (opts.minPlayers && opts.minPlayers > 0) {
    conds.push(sql`e.player_count >= ${opts.minPlayers}`);
  }
  if (opts.set) {
    conds.push(sql`e.metagame = ${opts.set}`);
  }
  if (opts.status === "live") {
    conds.push(sql`(coalesce(t.live, false) or e.status = 'inProgress') and e.status <> 'complete'`);
  } else if (opts.status === "upcoming") {
    conds.push(sql`e.status = 'upcoming'`);
  } else if (opts.status === "complete") {
    conds.push(sql`e.status = 'complete'`);
  }
  const where = conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``;
  const orderBy = opts.sort === "players" ? sql`e.player_count desc, e.starts_at desc` : sql`e.starts_at desc, e.player_count desc`;
  const raw = (await db.execute(sql`
    select e.id, e.name, e.kind, e.starts_at as "startsAt", e.player_count as "playerCount", e.metagame, e.status, e.address,
      w.legend as "winnerLegend", coalesce(p.nick, p.name) as "winnerName", p.hidden as "winnerHidden", coalesce(t.live, false) as live,
      count(*) over ()::int as total
    from event e
    left join tracked_event t on t.uvs_event_id = e.id
    left join lateral (
      select s.legend, s.player_id from standing s join event_round r on r.id = s.round_id
      where s.event_id = e.id order by r.phase_order desc, r.round_number desc, s.rank asc limit 1
    ) w on true
    left join player p on p.id = w.player_id
    ${where}
    order by ${orderBy}
    limit ${pageSize} offset ${(page - 1) * pageSize}
  `)) as unknown as (EventListRow & { total: number })[];
  const total = raw[0]?.total ?? 0;
  const rows: EventListRow[] = raw.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    startsAt: r.startsAt,
    playerCount: r.playerCount,
    metagame: r.metagame,
    status: r.status,
    address: r.address,
    winnerLegend: r.winnerLegend,
    winnerName: r.winnerName,
    winnerHidden: r.winnerHidden,
    live: r.live,
  }));
  return { rows, total };
}

export async function getEvents(): Promise<EventListRow[]> {
  return (await searchEvents({ page: 1, pageSize: 100 })).rows;
}

/** Colunas da migração 0008: lidas à parte, para a página não cair antes de a migração rodar. */
const DETAIL_COLUMNS = new Set(["format", "roundMinutes", "gameWins", "organizer"]);
const baseEventColumns = Object.fromEntries(Object.entries(getTableColumns(schema.event)).filter(([k]) => !DETAIL_COLUMNS.has(k))) as Omit<
  ReturnType<typeof getTableColumns<typeof schema.event>>,
  "format" | "roundMinutes" | "gameWins" | "organizer"
>;

export interface EventDetails {
  format: string | null;
  roundMinutes: number | null;
  gameWins: number | null;
  organizer: string | null;
}

async function getEventDetails(id: number): Promise<EventDetails> {
  const empty: EventDetails = { format: null, roundMinutes: null, gameWins: null, organizer: null };
  const db = getDb();
  if (!db) return empty;
  try {
    const [row] = await db
      .select({ format: schema.event.format, roundMinutes: schema.event.roundMinutes, gameWins: schema.event.gameWins, organizer: schema.event.organizer })
      .from(schema.event)
      .where(eq(schema.event.id, id));
    return row ?? empty;
  } catch (err) {
    // 42703 = coluna não existe (migração 0008 ainda não rodou em produção).
    for (let e = err as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === "42703") return empty;
    throw err;
  }
}

export async function getEvent(id: number) {
  const db = getDb();
  if (!db) return null;
  const [[ev], details] = await Promise.all([db.select(baseEventColumns).from(schema.event).where(eq(schema.event.id, id)), getEventDetails(id)]);
  if (!ev) return null;
  const rounds = await db.select().from(schema.eventRound).where(eq(schema.eventRound.eventId, id)).orderBy(asc(schema.eventRound.phaseOrder), asc(schema.eventRound.roundNumber));
  const withStandings = await db.selectDistinct({ roundId: schema.standing.roundId }).from(schema.standing).where(eq(schema.standing.eventId, id));
  const standingIds = new Set(withStandings.map((r) => r.roundId));
  const [live] = await db
    .select({ live: schema.trackedEvent.live, version: schema.liveState.version, changedAt: schema.liveState.changedAt, checkedAt: schema.liveState.checkedAt })
    .from(schema.trackedEvent)
    .leftJoin(schema.liveState, eq(schema.liveState.eventId, schema.trackedEvent.uvsEventId))
    .where(eq(schema.trackedEvent.uvsEventId, id));
  return {
    ...ev,
    ...details,
    rounds,
    standingRounds: rounds.filter((r) => standingIds.has(r.id)),
    live: { on: live?.live ?? false, version: live?.version ?? 0, changedAt: live?.changedAt ?? null, checkedAt: live?.checkedAt ?? null },
  };
}

/** Versão do pulso ao vivo de um evento (a página recarrega quando muda). */
export async function getLivePulse(id: number) {
  const db = getDb();
  if (!db) return null;
  const [row] = await db
    .select({ live: schema.trackedEvent.live, version: schema.liveState.version, changedAt: schema.liveState.changedAt })
    .from(schema.trackedEvent)
    .leftJoin(schema.liveState, eq(schema.liveState.eventId, schema.trackedEvent.uvsEventId))
    .where(eq(schema.trackedEvent.uvsEventId, id));
  return row ? { live: row.live, version: row.version ?? 0, changedAt: row.changedAt?.toISOString() ?? null } : null;
}

export interface MyMatchRow {
  playerId: number;
  name: string;
  realName: string;
  table: number | null;
  status: string;
  isBye: boolean;
  result: "win" | "loss" | "draw" | null;
  games: string | null;
  legend: string | null;
  opponentId: number | null;
  opponent: string | null;
  opponentLegend: string | null;
  rank: number | null;
  record: string | null;
}

/**
 * Uma linha por jogador na rodada atual (mesa, adversário, resultado) com a
 * posição mais recente, para o "achar minha mesa" do ao vivo.
 */
export async function getRoundPlayers(eventId: number, roundId: number, standingRoundId: number | null): Promise<MyMatchRow[]> {
  const db = getDb();
  if (!db) return [];
  const rows = (await db.execute(sql`
    with sides as (
      select m.*, m.player1_id as me, m.player2_id as opp, m.legend1 as my_legend, m.legend2 as opp_legend from match m where m.round_id = ${roundId}
      union all
      select m.*, m.player2_id, m.player1_id, m.legend2, m.legend1 from match m where m.round_id = ${roundId} and m.player2_id is not null
    )
    select s.me as "playerId", coalesce(p.nick, p.name) as name, p.name as "realName", s.table_number as "table", s.status, s.is_bye as "isBye", s.is_draw as "isDraw",
      s.winner_id as "winnerId", s.games_winner as "gamesWinner", s.games_loser as "gamesLoser",
      s.my_legend as legend, s.opp as "opponentId", case when o.hidden then null else coalesce(o.nick, o.name) end as opponent, s.opp_legend as "opponentLegend",
      st.rank, case when st.player_id is null then null else st.wins || '-' || st.losses || '-' || st.draws end as record
    from sides s
    join player p on p.id = s.me and not p.hidden
    left join player o on o.id = s.opp
    left join standing st on st.round_id = ${standingRoundId ?? -1} and st.player_id = s.me and st.event_id = ${eventId}
    order by lower(coalesce(p.nick, p.name))
  `)) as unknown as {
    playerId: number; name: string; realName: string; table: number | null; status: string; isBye: boolean; isDraw: boolean; winnerId: number | null;
    gamesWinner: number; gamesLoser: number; legend: string | null; opponentId: number | null; opponent: string | null; opponentLegend: string | null;
    rank: number | null; record: string | null;
  }[];
  return rows.map((r) => {
    const reported = r.status === "COMPLETE" || r.winnerId !== null || r.isDraw;
    const result = r.isBye ? "win" : !reported ? null : r.isDraw ? "draw" : r.winnerId === r.playerId ? "win" : "loss";
    const games = !reported || r.isBye ? null : result === "loss" ? `${r.gamesLoser}–${r.gamesWinner}` : `${r.gamesWinner}–${r.gamesLoser}`;
    return {
      playerId: r.playerId, name: r.name, realName: r.realName, table: r.table, status: r.status, isBye: r.isBye, result, games, legend: r.legend,
      opponentId: r.opponentId, opponent: r.opponent, opponentLegend: r.opponentLegend, rank: r.rank, record: r.record,
    };
  });
}

// ---------------------------------------------------------------------------
// Jogadores
// ---------------------------------------------------------------------------

export async function searchPlayers(q: string, limit = 50) {
  const db = getDb();
  if (!db || q.length < 2) return [];
  const rows = await db.execute(sql`
    select p.id, coalesce(p.nick, p.name) as name, p.name as "realName", p.country_code as country, count(distinct m.event_id)::int as events
    from player p join match m on m.player1_id = p.id or m.player2_id = p.id
    where not p.hidden and (p.name ilike ${`%${q}%`} or p.nick ilike ${`%${q}%`})
    group by p.id order by events desc, name limit ${limit}
  `);
  return rows as unknown as { id: number; name: string; realName: string; country: string | null; events: number }[];
}

export async function getPlayer(id: number) {
  const db = getDb();
  if (!db) return null;
  const [p] = await db.select().from(schema.player).where(eq(schema.player.id, id));
  // `name` vira o nome mostrado (nick); o nome da UVS fica em `realName`.
  return p && !p.hidden ? { ...p, name: p.nick ?? p.name, realName: p.name } : null;
}

/** Resultado do jogador em cada evento: lenda, posição final da primeira fase e campanha total. */
export async function getPlayerEvents(id: number) {
  const db = getDb();
  if (!db) return [];
  const rows = await db.execute(sql`
    with mine as (
      select m.event_id, m.is_bye, m.is_draw, m.winner_id, m.status,
        case when m.player1_id = ${id} then m.legend1 else m.legend2 end as legend
      from match m where m.player1_id = ${id} or m.player2_id = ${id}
    ), rec as (
      select event_id,
        count(*) filter (where status = 'COMPLETE' and not is_draw and winner_id = ${id})::int as wins,
        count(*) filter (where status = 'COMPLETE' and not is_draw and not is_bye and winner_id is distinct from ${id})::int as losses,
        count(*) filter (where status = 'COMPLETE' and is_draw)::int as draws,
        mode() within group (order by legend) as legend
      from mine group by event_id
    ), final as (
      select distinct on (s.event_id) s.event_id, s.rank, r.phase_order
      from standing s join event_round r on r.id = s.round_id
      where s.player_id = ${id}
      order by s.event_id, r.phase_order desc, r.round_number desc
    )
    select e.id, e.name, e.starts_at as "startsAt", e.kind, e.metagame, e.player_count as "playerCount", e.status,
      rec.wins, rec.losses, rec.draws, rec.legend, final.rank
    from rec join event e on e.id = rec.event_id left join final on final.event_id = rec.event_id
    order by e.starts_at desc
  `);
  return rows as unknown as {
    id: number; name: string; startsAt: string; kind: string; metagame: string | null; playerCount: number; status: string;
    wins: number; losses: number; draws: number; legend: string | null; rank: number | null;
  }[];
}

/** Campanha por lenda (sem byes; empates à parte). */
export async function getPlayerLegends(id: number) {
  const db = getDb();
  if (!db) return [];
  const rows = await db.execute(sql`
    with mine as (
      select m.event_id, m.is_draw, m.winner_id, case when m.player1_id = ${id} then m.legend1 else m.legend2 end as legend
      from match m where (m.player1_id = ${id} or m.player2_id = ${id}) and m.status = 'COMPLETE' and not m.is_bye
    )
    select legend, count(distinct event_id)::int as events,
      count(*) filter (where not is_draw and winner_id = ${id})::int as wins,
      count(*) filter (where not is_draw and winner_id is distinct from ${id})::int as losses,
      count(*) filter (where is_draw)::int as draws
    from mine where legend is not null group by legend order by count(*) desc
  `);
  return rows as unknown as { legend: string; events: number; wins: number; losses: number; draws: number }[];
}

export interface PlayerMatch {
  id: number;
  eventId: number;
  eventName: string;
  startsAt: string;
  phaseName: string;
  roundNumber: number;
  legend: string | null;
  opponentId: number | null;
  opponent: string | null;
  opponentHidden: boolean | null;
  opponentLegend: string | null;
  isBye: boolean;
  result: "win" | "loss" | "draw" | null;
  games: string | null;
}

/** Partidas do jogador, mais recentes primeiro; com `vs`, só contra esse adversário. */
export async function getPlayerMatches(id: number, opts: { vs?: number; limit?: number } = {}): Promise<PlayerMatch[]> {
  const db = getDb();
  if (!db) return [];
  const vs = opts.vs ? sql`and (case when m.player1_id = ${id} then m.player2_id else m.player1_id end) = ${opts.vs}` : sql``;
  const rows = (await db.execute(sql`
    select m.id, m.event_id as "eventId", e.name as "eventName", e.starts_at as "startsAt", r.phase_name as "phaseName", r.round_number as "roundNumber",
      case when m.player1_id = ${id} then m.legend1 else m.legend2 end as legend,
      case when m.player1_id = ${id} then m.player2_id else m.player1_id end as "opponentId",
      coalesce(o.nick, o.name) as opponent, o.hidden as "opponentHidden",
      case when m.player1_id = ${id} then m.legend2 else m.legend1 end as "opponentLegend",
      m.is_bye as "isBye", m.is_draw as "isDraw", m.winner_id as "winnerId", m.status, m.games_winner as "gamesWinner", m.games_loser as "gamesLoser"
    from match m
    join event e on e.id = m.event_id
    join event_round r on r.id = m.round_id
    left join player o on o.id = case when m.player1_id = ${id} then m.player2_id else m.player1_id end
    where (m.player1_id = ${id} or m.player2_id = ${id}) ${vs}
    order by e.starts_at desc, r.phase_order desc, r.round_number desc
    limit ${opts.limit ?? 200}
  `)) as unknown as (Omit<PlayerMatch, "result" | "games"> & { isDraw: boolean; winnerId: number | null; status: string; gamesWinner: number; gamesLoser: number })[];
  return rows.map(({ isDraw, winnerId, status, gamesWinner, gamesLoser, ...r }) => {
    const reported = status === "COMPLETE";
    const result = r.isBye ? "win" : !reported ? null : isDraw ? "draw" : winnerId === id ? "win" : "loss";
    const games = !reported || r.isBye ? null : result === "loss" ? `${gamesLoser}–${gamesWinner}` : `${gamesWinner}–${gamesLoser}`;
    return { ...r, result, games };
  });
}

export interface EventPlayerMatch {
  id: number;
  phaseName: string;
  roundNumber: number;
  table: number | null;
  opponentId: number | null;
  opponent: string | null;
  opponentHidden: boolean | null;
  opponentLegend: string | null;
  isBye: boolean;
  result: "win" | "loss" | "draw" | null;
  games: string | null;
}

/** Partidas de um jogador num evento, em ordem de rodada; com `uptoRound`, só até essa rodada. */
export async function getEventPlayerMatches(eventId: number, playerId: number, uptoRound?: number): Promise<EventPlayerMatch[]> {
  const db = getDb();
  if (!db) return [];
  const upto = uptoRound
    ? sql`and (r.phase_order, r.round_number) <= (select phase_order, round_number from event_round where id = ${uptoRound} and event_id = ${eventId})`
    : sql``;
  const rows = (await db.execute(sql`
    select m.id, r.phase_name as "phaseName", r.round_number as "roundNumber", m.table_number as "table",
      case when m.player1_id = ${playerId} then m.player2_id else m.player1_id end as "opponentId",
      coalesce(o.nick, o.name) as opponent, o.hidden as "opponentHidden",
      case when m.player1_id = ${playerId} then m.legend2 else m.legend1 end as "opponentLegend",
      m.is_bye as "isBye", m.is_draw as "isDraw", m.winner_id as "winnerId", m.status, m.games_winner as "gamesWinner", m.games_loser as "gamesLoser"
    from match m
    join event_round r on r.id = m.round_id
    left join player o on o.id = case when m.player1_id = ${playerId} then m.player2_id else m.player1_id end
    where m.event_id = ${eventId} and (m.player1_id = ${playerId} or m.player2_id = ${playerId}) ${upto}
    order by r.phase_order, r.round_number
  `)) as unknown as (Omit<EventPlayerMatch, "result" | "games"> & { isDraw: boolean; winnerId: number | null; status: string; gamesWinner: number; gamesLoser: number })[];
  return rows.map(({ isDraw, winnerId, status, gamesWinner, gamesLoser, ...r }) => {
    const reported = status === "COMPLETE";
    const result = r.isBye ? "win" : !reported ? null : isDraw ? "draw" : winnerId === playerId ? "win" : "loss";
    const games = !reported || r.isBye ? null : result === "loss" ? `${gamesLoser}–${gamesWinner}` : `${gamesWinner}–${gamesLoser}`;
    return { ...r, result, games };
  });
}

/**
 * Títulos do jogador em eventos encerrados, pela classificação final (última fase):
 * campeão (1º lugar) e "best of" (melhor colocado com a lenda, com ao menos MIN_BEST_OF_PILOTS pilotos dela).
 */
export async function getPlayerHonors(id: number) {
  const db = getDb();
  if (!db) return [];
  const rows = await db.execute(sql`
    with fr as (
      select distinct on (r.event_id) r.event_id, r.id as round_id
      from event_round r join event e on e.id = r.event_id and e.status = 'complete'
      where r.event_id in (select event_id from standing where player_id = ${id})
        and exists (select 1 from standing s where s.round_id = r.id)
      order by r.event_id, r.phase_order desc, r.round_number desc
    ), fin as (
      select s.event_id, s.player_id, s.rank, s.legend,
        min(s.rank) over (partition by s.event_id, s.legend) as best,
        count(*) over (partition by s.event_id, s.legend) as pilots
      from standing s join fr on fr.round_id = s.round_id
    )
    select e.id, e.name, e.kind, e.starts_at as "startsAt", e.player_count as "playerCount", fin.legend,
      fin.rank = 1 as won,
      (fin.legend is not null and fin.rank = fin.best and fin.pilots >= ${MIN_BEST_OF_PILOTS}) as "bestOf"
    from fin join event e on e.id = fin.event_id
    where fin.player_id = ${id}
      and (fin.rank = 1 or (fin.legend is not null and fin.rank = fin.best and fin.pilots >= ${MIN_BEST_OF_PILOTS}))
    order by e.starts_at desc
  `);
  return rows as unknown as { id: number; name: string; kind: string; startsAt: string; playerCount: number; legend: string | null; won: boolean; bestOf: boolean }[];
}

/** "Best of" de cada lenda no evento (classificação final): jogador → lenda. */
export async function getEventBestOf(eventId: number) {
  const db = getDb();
  if (!db) return new Map<number, string>();
  const rows = (await db.execute(sql`
    with fr as (
      select r.id from event_round r where r.event_id = ${eventId}
        and exists (select 1 from standing s where s.round_id = r.id)
      order by r.phase_order desc, r.round_number desc limit 1
    )
    select s.player_id as "playerId", s.rank, s.legend from standing s join fr on fr.id = s.round_id
  `)) as unknown as { playerId: number; rank: number; legend: string | null }[];
  return new Map([...bestOfByLegend(rows)].map(([legend, pid]) => [pid, legend]));
}

/** Lendas no evento, pela classificação da primeira fase (todos os jogadores). */
export async function getEventMeta(eventId: number) {
  const db = getDb();
  if (!db) return [];
  const rows = await db.execute(sql`
    with fr as (
      select r.id from event_round r where r.event_id = ${eventId}
        and exists (select 1 from standing s where s.round_id = r.id)
      order by r.phase_order asc, r.round_number desc limit 1
    )
    select s.legend, count(*)::int as players, min(s.rank)::int as "bestRank"
    from standing s join fr on fr.id = s.round_id
    where s.legend is not null group by s.legend order by players desc
  `);
  return rows as unknown as { legend: string; players: number; bestRank: number }[];
}

export async function getStandings(roundId: number, opts: { q?: string; page: number; pageSize: number }) {
  const db = getDb();
  if (!db) return { rows: [], total: 0 };
  const where = and(eq(schema.standing.roundId, roundId), opts.q ? or(ilike(schema.player.name, `%${opts.q}%`), ilike(schema.player.nick, `%${opts.q}%`)) : undefined);
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.standing).innerJoin(schema.player, eq(schema.player.id, schema.standing.playerId)).where(where);
  const rows = await db
    .select({ s: schema.standing, name: shownName, hidden: schema.player.hidden })
    .from(schema.standing)
    .innerJoin(schema.player, eq(schema.player.id, schema.standing.playerId))
    .where(where)
    .orderBy(asc(schema.standing.rank))
    .limit(opts.pageSize)
    .offset((opts.page - 1) * opts.pageSize);
  return { rows, total: count?.n ?? 0 };
}

export async function getPairings(roundId: number, opts: { q?: string; page: number; pageSize: number }) {
  const db = getDb();
  if (!db) return { rows: [], total: 0 };
  const q = opts.q ? `%${opts.q}%` : null;
  const filter = q ? sql`and (p1.name ilike ${q} or p1.nick ilike ${q} or p2.name ilike ${q} or p2.nick ilike ${q})` : sql``;
  const rows = (await db.execute(sql`
    select m.id, m.table_number as "table", m.status, m.is_bye as "isBye", m.is_draw as "isDraw", m.winner_id as "winnerId",
      m.games_winner as "gamesWinner", m.games_loser as "gamesLoser",
      m.player1_id as "p1Id", coalesce(p1.nick, p1.name) as "p1Name", p1.hidden as "p1Hidden", m.legend1 as "l1",
      m.player2_id as "p2Id", coalesce(p2.nick, p2.name) as "p2Name", p2.hidden as "p2Hidden", m.legend2 as "l2",
      count(*) over ()::int as total
    from match m left join player p1 on p1.id = m.player1_id left join player p2 on p2.id = m.player2_id
    where m.round_id = ${roundId} ${filter}
    order by m.table_number nulls last, m.id
    limit ${opts.pageSize} offset ${(opts.page - 1) * opts.pageSize}
  `)) as unknown as {
    id: number; table: number | null; status: string; isBye: boolean; isDraw: boolean; winnerId: number | null; gamesWinner: number; gamesLoser: number;
    p1Id: number | null; p1Name: string | null; p1Hidden: boolean | null; l1: string | null;
    p2Id: number | null; p2Name: string | null; p2Hidden: boolean | null; l2: string | null; total: number;
  }[];
  return { rows, total: rows[0]?.total ?? 0 };
}

/** Fases de eliminação simples (UVS: "RANKED_SINGLE_ELIMINATION"; TopDeck: "SINGLE_ELIMINATION"). */
export const isEliminationPhase = (phaseType: string) => phaseType.endsWith("SINGLE_ELIMINATION");

export interface BracketMatch {
  id: number;
  roundId: number;
  table: number | null;
  status: string;
  isBye: boolean;
  isDraw: boolean;
  winnerId: number | null;
  gamesWinner: number;
  gamesLoser: number;
  p1: number | null;
  p1Name: string | null;
  p1Hidden: boolean | null;
  l1: string | null;
  p2: number | null;
  p2Name: string | null;
  p2Hidden: boolean | null;
  l2: string | null;
}

/** Partidas do top cut (todas as rodadas de eliminação) e o seed de cada jogador no suíço. */
export async function getBracket(eventId: number, roundIds: number[], seedRoundId: number | null) {
  const db = getDb();
  if (!db || roundIds.length === 0) return { matches: [] as BracketMatch[], seeds: new Map<number, number>() };
  const matches = (await db.execute(sql`
    select m.id, m.round_id as "roundId", m.table_number as "table", m.status, m.is_bye as "isBye", m.is_draw as "isDraw", m.winner_id as "winnerId",
      m.games_winner as "gamesWinner", m.games_loser as "gamesLoser",
      m.player1_id as "p1", coalesce(p1.nick, p1.name) as "p1Name", p1.hidden as "p1Hidden", m.legend1 as "l1",
      m.player2_id as "p2", coalesce(p2.nick, p2.name) as "p2Name", p2.hidden as "p2Hidden", m.legend2 as "l2"
    from match m left join player p1 on p1.id = m.player1_id left join player p2 on p2.id = m.player2_id
    where m.event_id = ${eventId} and m.round_id in (${sql.join(roundIds.map((id) => sql`${id}`), sql`, `)})
    order by m.table_number nulls last, m.id
  `)) as unknown as BracketMatch[];
  const players = [...new Set(matches.flatMap((m) => [m.p1, m.p2]).filter((p): p is number => p !== null))];
  const seeds = new Map<number, number>();
  if (seedRoundId !== null && players.length > 0) {
    const rows = await db
      .select({ playerId: schema.standing.playerId, rank: schema.standing.rank })
      .from(schema.standing)
      .where(and(eq(schema.standing.roundId, seedRoundId), inArray(schema.standing.playerId, players)));
    for (const r of rows) seeds.set(r.playerId, r.rank);
  }
  return { matches, seeds };
}

/** Versões de impressão filtráveis no catálogo (o campo `variant` vem da galeria oficial). */
export const PRINT_VERSIONS = ["normal", "altArt", "overnumbered", "signed", "special"] as const;
export type PrintVersion = (typeof PRINT_VERSIONS)[number];

export const COLORLESS = "Colorless";

export interface CardFilters {
  q?: string;
  type?: string;
  domain?: string;
  set?: string;
  version?: PrintVersion;
  /** Cartas base já filtradas pela busca com sintaxe; substitui o filtro por texto. */
  cardIds?: string[];
  page: number;
  pageSize: number;
}

const versionWhere: Record<PrintVersion, SQL> = {
  normal: sql`${schema.cardPrint.variant} is null`,
  altArt: sql`${schema.cardPrint.variant} = 'alt art'`,
  overnumbered: sql`${schema.cardPrint.variant} like 'overnumbered%'`,
  signed: sql`${schema.cardPrint.variant} like '%signed%'`,
  special: sql`${schema.cardPrint.variant} = 'special'`,
};

/**
 * Lista impressões, não cartas base: cada print aparece no seu próprio set, com sua arte,
 * e as variantes (alt art, overnumbered, assinadas) aparecem como itens próprios.
 */
export async function searchCards(f: CardFilters) {
  const db = getDb();
  if (!db) return { rows: [], total: 0 };
  const where: SQL[] = [];
  if (f.cardIds) {
    if (!f.cardIds.length) return { rows: [], total: 0 };
    where.push(inArray(schema.card.id, f.cardIds));
  } else if (f.q) {
    const like = `%${f.q}%`;
    where.push(or(ilike(schema.card.name, like), ilike(schema.card.rulesText, like), ilike(schema.card.subtitle, like))!);
  }
  if (f.type) where.push(eq(schema.card.type, f.type as "Unit"));
  // Incolor = carta sem domínio (campos de batalha, tokens e algumas unidades e equipamentos).
  if (f.domain === COLORLESS) where.push(sql`cardinality(${schema.card.domains}) = 0`);
  else if (f.domain) where.push(sql`${f.domain} = any(${schema.card.domains})`);
  if (f.set) where.push(eq(schema.cardPrint.setId, f.set));
  if (f.version) where.push(versionWhere[f.version]);
  const cond = where.length ? and(...where) : undefined;
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.cardPrint)
    .innerJoin(schema.card, eq(schema.card.id, schema.cardPrint.cardId))
    .where(cond);
  const rows = await db
    .select({ card: schema.card, print: schema.cardPrint })
    .from(schema.cardPrint)
    .innerJoin(schema.card, eq(schema.card.id, schema.cardPrint.cardId))
    .where(cond)
    .orderBy(asc(schema.cardPrint.setId), asc(schema.cardPrint.collectorNumber), asc(schema.cardPrint.publicCode))
    .limit(f.pageSize)
    .offset((f.page - 1) * f.pageSize);
  return { rows, total: count?.n ?? 0 };
}

export async function getSets() {
  const db = getDb();
  if (!db) return [];
  return db.select().from(schema.cardSet).orderBy(asc(schema.cardSet.id));
}

export async function getLegendsBySlugs(slugs: string[]) {
  const db = getDb();
  if (!db || !slugs.length) return new Map<string, LegendInfo>();
  const rows = await db
    .select({ slug: schema.legend.slug, champion: schema.legend.champion, title: schema.legend.title, domains: schema.legend.domains, cardId: schema.legend.cardId })
    .from(schema.legend)
    .where(inArray(schema.legend.slug, slugs));
  return new Map(rows.map((r) => [r.slug, r]));
}

/** Adversários mais enfrentados, com a campanha contra cada um. */
export async function getTopOpponents(id: number, limit = 10) {
  const db = getDb();
  if (!db) return [];
  const rows = await db.execute(sql`
    with mine as (
      select case when m.player1_id = ${id} then m.player2_id else m.player1_id end as opp, m.is_draw, m.winner_id
      from match m where (m.player1_id = ${id} or m.player2_id = ${id}) and m.status = 'COMPLETE' and not m.is_bye
    )
    select o.id, coalesce(o.nick, o.name) as name, count(*)::int as matches,
      count(*) filter (where not is_draw and winner_id = ${id})::int as wins,
      count(*) filter (where not is_draw and winner_id is distinct from ${id})::int as losses,
      count(*) filter (where is_draw)::int as draws
    from mine join player o on o.id = mine.opp and not o.hidden
    group by o.id having count(*) > 1 order by matches desc, wins desc limit ${limit}
  `);
  return rows as unknown as { id: number; name: string; matches: number; wins: number; losses: number; draws: number }[];
}

const poolCache = globalThis as unknown as { crPool?: { at: number; cards: PoolCard[] } };
const POOL_TTL_MS = 60 * 60 * 1000;

/** Todas as cartas jogáveis (sem fichas), com os códigos das impressões. Fica em memória por 1 h. */
export async function getCardPool(): Promise<PoolCard[]> {
  const hit = poolCache.crPool;
  if (hit && Date.now() - hit.at < POOL_TTL_MS) return hit.cards;
  const db = getDb();
  if (!db) return [];
  const rows = await db.execute(sql`
    select c.id, c.name, c.subtitle, c.type, c.supertypes, c.tags, c.domains::text[] as domains,
      c.energy_cost as "energyCost", c.power_cost as "powerCost", c.might, c.rules_text as "rulesText",
      b.code, b.set_id as "setId", b.collector_number as "number", b.rarity,
      array_agg(p.code order by p.code) as codes
    from card c
    join card_print b on b.id = c.id
    join card_print p on p.card_id = c.id
    where c.type is not null and not ('Token' = any(c.supertypes))
    group by c.id, b.code, b.set_id, b.collector_number, b.rarity
    order by b.set_id, b.collector_number
  `);
  const cards = rows as unknown as PoolCard[];
  poolCache.crPool = { at: Date.now(), cards };
  return cards;
}


/** Uma carta pelo código de qualquer impressão (OGN-007, ogn-007a…), com todas as impressões. */
export async function getCardByCode(code: string) {
  const db = getDb();
  if (!db) return null;
  const [hit] = await db.select({ cardId: schema.cardPrint.cardId }).from(schema.cardPrint).where(sql`upper(${schema.cardPrint.code}) = upper(${code})`).limit(1);
  if (!hit) return null;
  const [card] = await db.select().from(schema.card).where(eq(schema.card.id, hit.cardId));
  if (!card) return null;
  const prints = await db.select().from(schema.cardPrint).where(eq(schema.cardPrint.cardId, card.id)).orderBy(asc(schema.cardPrint.setId), asc(schema.cardPrint.collectorNumber), asc(schema.cardPrint.code));
  const [legend] = await db.select({ slug: schema.legend.slug }).from(schema.legend).where(eq(schema.legend.cardId, card.id));
  const base = prints.find((p) => p.id === card.id) ?? prints[0]!;
  return { card, prints, base, legendSlug: legend?.slug ?? null };
}

export interface EventPlayerRow {
  playerId: number;
  name: string;
  legend: string | null;
  wins: number;
  losses: number;
  draws: number;
  rank: number | null;
  /** Mesa, adversário e resultado na rodada mais recente (para quem acompanha ao vivo). */
  roundId: number | null;
  table: number | null;
  isBye: boolean;
  result: "win" | "loss" | "draw" | null;
  opponentId: number | null;
  opponent: string | null;
  opponentLegend: string | null;
  total: number;
}

/**
 * Todos os jogadores do evento: lenda, campanha somando todas as rodadas, posição na última
 * classificação publicada e a partida da rodada mais recente. Filtra por nome ou por ids
 * (aba "Seguindo"); jogadores ocultos ficam de fora.
 */
export async function getEventPlayers(
  eventId: number,
  opts: { live: boolean; standingRoundId: number | null; q?: string; ids?: number[]; page: number; pageSize: number; order: "name" | "rank" },
): Promise<EventPlayerRow[]> {
  const db = getDb();
  if (!db) return [];
  if (opts.ids && opts.ids.length === 0) return [];
  const q = opts.q ? `%${opts.q}%` : null;
  const filters: SQL[] = [];
  if (q) filters.push(sql`(p.name ilike ${q} or p.nick ilike ${q})`);
  if (opts.ids) filters.push(sql`p.id in (${sql.join(opts.ids.map((id) => sql`${id}`), sql`, `)})`);
  const where = filters.length ? sql`and ${sql.join(filters, sql` and `)}` : sql``;
  const order = opts.order === "rank" ? sql`st.rank nulls last, lower(coalesce(p.nick, p.name))` : sql`lower(coalesce(p.nick, p.name))`;
  const rows = (await db.execute(sql`
    with sides as (
      select m.round_id, m.table_number, m.status, m.is_bye, m.is_draw, m.winner_id, m.player1_id as me, m.player2_id as opp, m.legend1 as legend, m.legend2 as opp_legend
      from match m where m.event_id = ${eventId} and m.player1_id is not null
      union all
      select m.round_id, m.table_number, m.status, m.is_bye, m.is_draw, m.winner_id, m.player2_id, m.player1_id, m.legend2, m.legend1
      from match m where m.event_id = ${eventId} and m.player2_id is not null
    ), agg as (
      select me,
        count(*) filter (where (status = 'COMPLETE' or winner_id is not null) and not is_draw and winner_id = me)::int as wins,
        count(*) filter (where (status = 'COMPLETE' or winner_id is not null) and not is_draw and not is_bye and winner_id is distinct from me)::int as losses,
        count(*) filter (where is_draw)::int as draws,
        mode() within group (order by legend) as legend
      from sides group by me
    ), cur as (
      -- Rodada mais recente que já tem pairings (a UVS cria as rodadas seguintes vazias).
      select s.* from sides s where ${opts.live} and s.round_id = (
        select r.id from event_round r where r.event_id = ${eventId} and exists (select 1 from match m where m.round_id = r.id)
        order by r.phase_order desc, r.round_number desc limit 1
      )
    )
    select p.id as "playerId", coalesce(p.nick, p.name) as name, coalesce(st.legend, a.legend) as legend, a.wins, a.losses, a.draws, st.rank,
      c.round_id as "roundId", c.table_number as "table", coalesce(c.is_bye, false) as "isBye", c.is_draw as "isDraw", c.winner_id as "winnerId", c.status,
      c.opp as "opponentId", case when o.hidden then null else coalesce(o.nick, o.name) end as opponent, c.opp_legend as "opponentLegend",
      count(*) over ()::int as total
    from agg a
    join player p on p.id = a.me and not p.hidden
    left join standing st on st.round_id = ${opts.standingRoundId ?? -1} and st.player_id = a.me and st.event_id = ${eventId}
    left join cur c on c.me = a.me
    left join player o on o.id = c.opp
    where true ${where}
    order by ${order}
    limit ${opts.pageSize} offset ${(opts.page - 1) * opts.pageSize}
  `)) as unknown as (Omit<EventPlayerRow, "result"> & { isDraw: boolean | null; winnerId: number | null; status: string | null })[];
  return rows.map(({ isDraw, winnerId, status, ...r }) => {
    const reported = status === "COMPLETE" || winnerId !== null || Boolean(isDraw);
    const result = r.isBye ? "win" : status === null || !reported ? null : isDraw ? "draw" : winnerId === r.playerId ? "win" : "loss";
    return { ...r, result };
  });
}

/** Classificação filtrada por lenda (aba Meta). */
export async function getLegendStandings(roundId: number, legend: string) {
  const db = getDb();
  if (!db) return [];
  return db
    .select({ s: schema.standing, name: shownName, hidden: schema.player.hidden })
    .from(schema.standing)
    .innerJoin(schema.player, eq(schema.player.id, schema.standing.playerId))
    .where(and(eq(schema.standing.roundId, roundId), eq(schema.standing.legend, legend)))
    .orderBy(asc(schema.standing.rank))
    .limit(200);
}

/**
 * Matchups de um evento só, com a mesma regra da matriz geral: sem byes, empates nem espelhos.
 * Conta também resultados já reportados da rodada em andamento.
 */
export async function getEventMatchups(eventId: number) {
  const db = getDb();
  if (!db) return { cells: {} as Record<string, [number, number]>, totals: new Map<string, { wins: number; losses: number }>() };
  const rows = (await db.execute(sql`
    with sides as (
      select m.legend1 as legend, m.legend2 as opp, m.winner_id = m.player1_id as won from match m
      where m.event_id = ${eventId} and not m.is_bye and not m.is_draw and m.winner_id is not null and m.player2_id is not null
      union all
      select m.legend2, m.legend1, m.winner_id = m.player2_id from match m
      where m.event_id = ${eventId} and not m.is_bye and not m.is_draw and m.winner_id is not null and m.player2_id is not null
    )
    select legend, opp, count(*) filter (where won)::int as wins, count(*) filter (where not won)::int as losses
    from sides where legend is not null and opp is not null and legend <> opp
    group by legend, opp
  `)) as unknown as { legend: string; opp: string; wins: number; losses: number }[];
  const cells: Record<string, [number, number]> = {};
  const totals = new Map<string, { wins: number; losses: number }>();
  for (const r of rows) {
    cells[`${r.legend}|${r.opp}`] = [r.wins, r.losses];
    const t = totals.get(r.legend) ?? { wins: 0, losses: 0 };
    t.wins += r.wins;
    t.losses += r.losses;
    totals.set(r.legend, t);
  }
  return { cells, totals };
}
