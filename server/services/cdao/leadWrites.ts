import { eq, sql } from "drizzle-orm";
import { activityLogs, leads, users } from "../../db/schema/index.js";
import { AppError } from "../../lib/errors.js";
import { UUID_RE, notFound, queryDateBound, requireDb } from "./common.js";
import { getLead } from "./leads.js";

const ACTOR = "CDAO Gateway";
const SOURCE = "cdao-gateway";
const MAX_STATUS_LENGTH = 255;
const MAX_TYPE_LENGTH = 100;
const MAX_NOTE_LENGTH = 5000;

type Body = Record<string, unknown>;

function requireBody(body: unknown): Body {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError("A JSON object body is required", 400);
  }
  return body as Body;
}

/** Writes accept an explicit field list only, so nothing else is ever persisted. */
function rejectUnknownFields(body: Body, allowed: readonly string[]): void {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw new AppError(`Unsupported field(s): ${unknown.join(", ")}`, 400);
  }
}

function textField(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new AppError(`${name} must be a non-empty string`, 400);
  }
  const text = value.trim();
  if (text.length > max) {
    throw new AppError(`${name} must be at most ${max} characters`, 400);
  }
  return text;
}

/**
 * PATCH /leads/:id — status (lead stage), assigned_owner (user id or null) and
 * next_action. The CRM has no next-action column, so next_action is recorded in
 * the lead's activity log only. Runs in one transaction with an audit entry.
 */
export async function updateLead(leadId: string, rawBody: unknown) {
  const body = requireBody(rawBody);
  rejectUnknownFields(body, ["status", "next_action", "assigned_owner"]);
  if (!UUID_RE.test(leadId)) {
    throw notFound("Lead");
  }
  if (!("status" in body || "next_action" in body || "assigned_owner" in body)) {
    throw new AppError("Provide at least one of: status, next_action, assigned_owner", 400);
  }

  const status =
    "status" in body ? textField(body.status, "status", MAX_STATUS_LENGTH) : undefined;
  const nextAction =
    "next_action" in body
      ? textField(body.next_action, "next_action", MAX_NOTE_LENGTH)
      : undefined;
  let owner: string | null | undefined;
  if ("assigned_owner" in body) {
    if (body.assigned_owner === null) {
      owner = null;
    } else if (typeof body.assigned_owner === "string" && UUID_RE.test(body.assigned_owner)) {
      owner = body.assigned_owner;
    } else {
      throw new AppError("assigned_owner must be a user id (uuid) or null", 400);
    }
  }

  await requireDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ stage: leads.stage, owner: leads.assignedSalesRep })
      .from(leads)
      .where(eq(leads.id, leadId))
      .for("update")
      .limit(1);
    if (!current) {
      throw notFound("Lead");
    }

    const changes: Record<string, unknown> = {};
    const patch: { stage?: string; assignedSalesRep?: string | null } = {};

    if (status !== undefined) {
      // Only existing stages are accepted, so a typo can't create a phantom pipeline stage.
      const [known] = await tx
        .select({ stage: leads.stage })
        .from(leads)
        .where(sql`lower(${leads.stage}) = ${status.toLowerCase()}`)
        .limit(1);
      if (!known?.stage) {
        throw new AppError("status must match an existing lead stage", 400);
      }
      patch.stage = known.stage;
      changes.status = { from: current.stage, to: known.stage };
    }

    if (owner !== undefined) {
      if (owner) {
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, owner))
          .limit(1);
        if (!user) {
          throw new AppError("assigned_owner must be an existing user", 400);
        }
      }
      patch.assignedSalesRep = owner;
      changes.assigned_owner = { from: current.owner, to: owner };
    }

    if (nextAction !== undefined) {
      changes.next_action = nextAction;
    }

    if (Object.keys(patch).length) {
      await tx
        .update(leads)
        .set({ ...patch, updatedDate: new Date() })
        .where(eq(leads.id, leadId));
    }

    await tx.insert(activityLogs).values({
      entityType: "Lead",
      entityId: leadId,
      action: "CDAO Lead Update",
      details: { source: SOURCE, changes },
      userName: ACTOR,
      timestamp: new Date(),
    });
  });

  return getLead(leadId);
}

/** POST /leads/:id/activities — appends a type/note/occurred_at entry to the lead's activity log. */
export async function addLeadActivity(leadId: string, rawBody: unknown) {
  const body = requireBody(rawBody);
  rejectUnknownFields(body, ["type", "note", "occurred_at"]);
  if (!UUID_RE.test(leadId)) {
    throw notFound("Lead");
  }

  const type = textField(body.type, "type", MAX_TYPE_LENGTH);
  const note =
    body.note === undefined ? undefined : textField(body.note, "note", MAX_NOTE_LENGTH);
  const occurredAt = queryDateBound(body.occurred_at, "occurred_at", "start") ?? new Date();

  const db = requireDb();
  const [lead] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) {
    throw notFound("Lead");
  }

  const [row] = await db
    .insert(activityLogs)
    .values({
      entityType: "Lead",
      entityId: leadId,
      action: `CDAO Activity: ${type}`,
      details: { source: SOURCE, type, note: note ?? null },
      userName: ACTOR,
      timestamp: occurredAt,
    })
    .returning({ id: activityLogs.id });

  return {
    data: {
      id: row.id,
      lead_id: leadId,
      type,
      note: note ?? null,
      occurred_at: occurredAt.toISOString(),
    },
  };
}
