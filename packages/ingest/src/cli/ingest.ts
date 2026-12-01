/**
 * Importa os eventos acompanhados (ou só os ids passados) e recalcula as estatísticas.
 *   pnpm ingest            # apenas os novos ou ainda não encerrados
 *   pnpm ingest --live     # só os marcados como ao vivo
 *   pnpm ingest 857452     # um evento específico (precisa estar acompanhado)
 *   pnpm ingest --force    # rebaixa todos, inclusive rodadas já completas
 */
import "./env";
import { parseArgs } from "node:util";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, schema } from "@cr/db";
import { ingestEvent } from "../ingest-event";
import { recomputeStats } from "../recompute";
import { UvsClient } from "../uvs/client";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { live: { type: "boolean", default: false }, force: { type: "boolean", default: false }, "no-stats": { type: "boolean", default: false } },
});
const db = createDb();
const client = new UvsClient({ log: console.warn });

const tracked = positionals.length
  ? await db.select().from(schema.trackedEvent).where(inArray(schema.trackedEvent.uvsEventId, positionals.map(Number)))
  : values.live
    ? await db.select().from(schema.trackedEvent).where(eq(schema.trackedEvent.live, true))
    : values.force
      ? await db.select().from(schema.trackedEvent)
      : await db
          .select({ t: schema.trackedEvent })
          .from(schema.trackedEvent)
          .leftJoin(schema.event, eq(schema.event.id, schema.trackedEvent.uvsEventId))
          .where(sql`${schema.event.id} is null or ${schema.event.status} <> 'complete'`)
          .then((rows) => rows.map((r) => r.t));

if (!tracked.length) {
  console.log("Nenhum evento pendente para importar.");
  process.exit(0);
}

const started = Date.now();
let failures = 0;
for (const t of tracked) {
  console.log(`Evento ${t.uvsEventId}…`);
  try {
    const r = await ingestEvent(db, client, t.uvsEventId, {
      kind: t.kind,
      metagameOverride: t.metagameOverride,
      force: values.force,
      log: console.log,
    });
    console.log(`  ${r.event} [${r.metagame ?? "?"}]: ${r.matches} partidas, ${r.standings} standings`);
    if (r.unknownLegends.length) console.warn(`  Lendas não reconhecidas: ${r.unknownLegends.join("; ")}`);
  } catch (err) {
    failures++;
    console.error(`  Falhou: ${(err as Error).message}`);
  }
}
console.log(`${client.requests} requisições à UVS em ${Math.round((Date.now() - started) / 1000)}s`);

if (!values["no-stats"]) await recomputeStats(db, console.log);
process.exit(failures ? 1 : 0);
