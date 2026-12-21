import { and, count, gte, lt, type SQL } from "drizzle-orm";
import { eventStageEnum, events, leads } from "../../db/schema/index.js";
import { assertRange, queryDateBound, requireDb, type Query } from "./common.js";

interface StageCount {
  stage: string | null;
  count: number;
}

const CHANNEL_ORDER: readonly string[] = ["B2B", "B2C"];
const EVENT_STAGE_ORDER: readonly string[] = eventStageEnum.enumValues;

/** Position in a preferred order; unknown and null values sort last. */
function rank(order: readonly string[], value: string | null): number {
  const index = value === null ? -1 : order.indexOf(value);
  return index === -1 ? order.length : index;
}

function sumCounts(rows: readonly StageCount[]): number {
  return rows.reduce((sum, row) => sum + row.count, 0);
}

/**
 * Sales pipeline snapshot for an optional [start, end) window:
 * - leads created in the window, by channel (B2B/B2C) and current stage
 * - events whose event_date falls in the window, by stage
 */
export async function getPipeline(query: Query) {
  const start = queryDateBound(query.start, "start", "start");
  const end = queryDateBound(query.end, "end", "end");
  assertRange(start, end);

  const leadConditions: SQL[] = [];
  const eventConditions: SQL[] = [];
  if (start) {
    leadConditions.push(gte(leads.createdDate, start));
    eventConditions.push(gte(events.eventDate, start));
  }
  if (end) {
    leadConditions.push(lt(leads.createdDate, end));
    eventConditions.push(lt(events.eventDate, end));
  }

  const db = requireDb();
  const [leadRows, eventRows] = await Promise.all([
    db
      .select({ channel: leads.channel, stage: leads.stage, count: count() })
      .from(leads)
      .where(and(...leadConditions))
      .groupBy(leads.channel, leads.stage),
    db
      .select({ stage: events.stage, count: count() })
      .from(events)
      .where(and(...eventConditions))
      .groupBy(events.stage),
  ]);

  const channels = new Map<string | null, StageCount[]>();
  for (const row of leadRows) {
    const stages = channels.get(row.channel) ?? [];
    stages.push({ stage: row.stage, count: row.count });
    channels.set(row.channel, stages);
  }
  const byChannel = [...channels.entries()]
    .sort(([a], [b]) => rank(CHANNEL_ORDER, a) - rank(CHANNEL_ORDER, b))
    .map(([channel, stages]) => ({
      channel,
      total: sumCounts(stages),
      stages: stages.sort(
        (a, b) => b.count - a.count || String(a.stage).localeCompare(String(b.stage))
      ),
    }));

  const eventStages: StageCount[] = eventRows
    .map((row) => ({ stage: row.stage, count: row.count }))
    .sort((a, b) => rank(EVENT_STAGE_ORDER, a.stage) - rank(EVENT_STAGE_ORDER, b.stage));

  return {
    data: {
      range: {
        start: start?.toISOString() ?? null,
        end_exclusive: end?.toISOString() ?? null,
      },
      leads: {
        basis: "leads created in range, grouped by channel and current stage",
        total: sumCounts(leadRows),
        by_channel: byChannel,
      },
      events: {
        basis: "events whose event_date is in range, grouped by stage",
        total: sumCounts(eventStages),
        stages: eventStages,
      },
    },
  };
}
