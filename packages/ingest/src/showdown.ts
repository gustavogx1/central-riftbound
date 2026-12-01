import { type Db, type EventKind, schema } from "@cr/db";
import type { UvsClient } from "./uvs/client";
import { uvsEventSearch, type UvsEventSummary } from "./uvs/schemas";

/**
 * Showdown Series: torneios abertos de organizadores parceiros, chancelados pela
 * Riot e cadastrados na UVS. O menor nível (Tier III) começa em 128 jogadores;
 * abaixo disso o nome "Showdown" costuma ser só o apelido de um evento de loja.
 */
export const SHOWDOWN_MIN_PLAYERS = 128;
/** Eventos paralelos (grinders, rebounds, "daily") no mesmo fim de semana. */
export const SHOWDOWN_SIDE_MIN_PLAYERS = 64;
/** Piso mínimo para acompanhar outros torneios construídos na UVS (evita chaves de teste). */
export const COMMUNITY_MIN_PLAYERS = 8;

const SIDE = /grinder|rebound|daily|pre-?showdown|last chance|side event|trial/i;
/** Formatos limitados não entram: o meta é de construído. */
const LIMITED = /sealed|draft|booster|pre-?con/i;

/**
 * Tamanho que conta para a regra. Antes de começar, a UVS ainda não tem o total
 * (quem se inscreve fora dela aparece só no dia), então vale a capacidade.
 */
export function showdownSize(e: UvsEventSummary): number {
  const started = e.starting_player_count ?? 0;
  if (e.display_status === "complete") return started;
  return Math.max(started, e.registered_user_count ?? 0, e.capacity ?? 0);
}

/** Regional Qualifier / Regional Championship da Riot: milhares de jogadores. */
export const REGIONAL_MIN_PLAYERS = 256;
const REGIONAL_MAIN = /regional (qualifier|championship)/i;
/** Pre-Regional Challenge e Regional Rebound, no mesmo fim de semana. */
const REGIONAL_SIDE = /pre-?regional|regional rebound/i;
/** Os outros construídos do fim de semana: "Super Nexus Night - RQ Los Angeles" etc. */
const RQ_SIDE = /\s-\s+RQ\s/;
/** Eventos em dupla, trio ou todos contra todos não entram: as estatísticas são de 1 contra 1. */
const TEAM = /2v2|team|trios|free-?for-?all|\bffa\b/i;
/** "Road to Regionals" e afins são eventos de loja. */
const REGIONAL_STORE = /road to/i;
const MAJOR_NAME = /\b(national|major|invitational|summit|open|championship|qualifier)\b|\$\s?\d[\d,.]*\s?k?|\b\d+\s?k\b/i;

/** "main" (Regional), "side" (paralelo do Regional) ou null (fora). */
export function classifyRegional(e: UvsEventSummary): "main" | "side" | null {
  if (e.game_type !== "RIFTBOUND" || e.is_test_event) return null;
  if (LIMITED.test(e.name) || TEAM.test(e.name) || REGIONAL_STORE.test(e.name)) return null;
  if (e.gameplay_format && e.gameplay_format.name !== "Constructed") return null;
  const size = showdownSize(e);
  if (REGIONAL_SIDE.test(e.name) || RQ_SIDE.test(e.name)) return size >= SHOWDOWN_SIDE_MIN_PLAYERS ? "side" : null;
  if (REGIONAL_MAIN.test(e.name)) return size >= REGIONAL_MIN_PLAYERS ? "main" : null;
  return null;
}

/** "showdown" (principal), "side" (paralelo) ou null (fora). */
export function classifyShowdown(e: UvsEventSummary): "showdown" | "side" | null {
  if (e.game_type !== "RIFTBOUND" || e.is_test_event) return null;
  if (!/showdown/i.test(e.name) || LIMITED.test(e.name) || TEAM.test(e.name)) return null;
  if (e.gameplay_format && e.gameplay_format.name !== "Constructed") return null;
  const size = showdownSize(e);
  if (SIDE.test(e.name)) return size >= SHOWDOWN_SIDE_MIN_PLAYERS ? "side" : null;
  return size >= SHOWDOWN_MIN_PLAYERS ? "showdown" : null;
}

/** Classifica qualquer torneio construído 1v1 de Riftbound na UVS com 8+ jogadores. */
export function classifyUvsEvent(e: UvsEventSummary): EventKind | null {
  if (e.game_type !== "RIFTBOUND" || e.is_test_event) return null;
  if (LIMITED.test(e.name) || TEAM.test(e.name)) return null;
  if (e.gameplay_format && e.gameplay_format.name !== "Constructed") return null;
  const regional = classifyRegional(e);
  if (regional) return regional;
  const showdown = classifyShowdown(e);
  if (showdown) return showdown;
  const size = showdownSize(e);
  if (size < COMMUNITY_MIN_PLAYERS) return null;
  if (!REGIONAL_STORE.test(e.name) && (SIDE.test(e.name) || REGIONAL_SIDE.test(e.name) || RQ_SIDE.test(e.name) || /\bchallenge\b/i.test(e.name))) {
    return "side";
  }
  if (size >= SHOWDOWN_MIN_PLAYERS && !REGIONAL_STORE.test(e.name) && MAJOR_NAME.test(e.name)) {
    return "showdown";
  }
  return "community";
}

/** Termos buscados na UVS (poucas requisições no total) para descobrir eventos competitivos e da comunidade. */
const SEARCHES: [string, (e: UvsEventSummary) => EventKind | null][] = [
  ["Showdown", classifyUvsEvent],
  ["Regional", classifyUvsEvent],
  ["RQ", classifyUvsEvent],
  ["Invitational", classifyUvsEvent],
  ["Summit", classifyUvsEvent],
  ["National", classifyUvsEvent],
  ["Challenge", classifyUvsEvent],
  ["Qualifier", classifyUvsEvent],
];

/**
 * Busca na UVS os eventos competitivos e torneios nomeados de Riftbound e devolve os
 * classificados em Regionais, Showdowns, paralelos e comunidade.
 */
export async function findShowdowns(client: UvsClient) {
  const found = new Map<number, UvsEventSummary & { start_datetime: string; kind: EventKind }>();
  for (const [name, classify] of SEARCHES) {
    for (let p = 1; ; p++) {
      const res = await client.get(`events/?page=${p}&page_size=250&name=${name}`, (d) => uvsEventSearch.parse(d));
      for (const e of res.results) {
        const kind = classify(e);
        if (kind && e.start_datetime && !found.has(e.id)) found.set(e.id, { ...e, start_datetime: e.start_datetime, kind });
      }
      if (!res.next) break;
    }
  }
  return [...found.values()].sort((a, b) => a.start_datetime.localeCompare(b.start_datetime));
}

export const findUvsEvents = findShowdowns;

/**
 * Passa a acompanhar os eventos novos da UVS. Quem já está na lista não muda (um
 * evento cadastrado à mão com outro tipo continua como está), e os ids em
 * `ignore` nunca entram.
 */
export async function trackShowdowns(db: Db, client: UvsClient, opts: { ignore?: number[] } = {}) {
  const ignore = new Set(opts.ignore ?? []);
  const found = (await findShowdowns(client)).filter((e) => !ignore.has(e.id));
  if (!found.length) return { found, added: [] as number[] };
  const added: number[] = [];
  for (let i = 0; i < found.length; i += 500) {
    const batch = found.slice(i, i + 500);
    const rows = await db
      .insert(schema.trackedEvent)
      .values(batch.map((e) => ({ uvsEventId: e.id, kind: e.kind })))
      .onConflictDoNothing()
      .returning({ id: schema.trackedEvent.uvsEventId });
    for (const r of rows) added.push(r.id);
  }
  return { found, added };
}
