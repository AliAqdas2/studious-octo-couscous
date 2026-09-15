import { and, asc, count, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { clients, events, leads } from "../../db/schema/index.js";
import { companyIdSql, companyNameSql } from "./companyId.js";
import {
  UUID_RE,
  assertRange,
  notFound,
  pageParams,
  paginated,
  queryDateBound,
  queryList,
  requireDb,
  type Query,
} from "./common.js";

/** The lead behind an event: its lead_id, else the lead it was converted from. */
const eventLeadId = sql<string | null>`coalesce(${events.leadId}, ${events.sourceLeadId})`;

/** Company for an event: the client's company, else the lead's. */
const eventCompanyName = sql<string | null>`coalesce(${companyNameSql(clients.company)}, ${companyNameSql(leads.company)})`;

/**
 * Event fields exposed to the CDAO gateway. Deliberately excluded: deposit and
 * cost amounts, free-text notes (dietary, accessibility, special requests,
 * feedback, cancellation reason), POC email/phone, document links, JSON blobs.
 */
const eventFields = {
  id: events.id,
  event_name: events.eventName,
  event_type: events.eventType,
  event_format: events.eventFormat,
  stage: events.stage,
  event_date: events.eventDate,
  start_time: events.startTime,
  venue: events.venue,
  venue_mode: events.venueMode,
  headcount: events.headcount,
  headcount_min: events.headcountMin,
  headcount_max: events.headcountMax,
  lead_id: eventLeadId,
  client_id: events.clientId,
  company: eventCompanyName,
  company_id: companyIdSql(eventCompanyName),
  poc_name: events.pocName,
  deposit_received: events.depositReceived,
  invoice_status: events.invoiceStatus,
  inventory_status: events.inventoryStatus,
  is_competition: events.isCompetition,
  alcohol_included: events.alcoholIncluded,
  satisfaction_rating: events.satisfactionRating,
  created_date: events.createdDate,
  updated_date: events.updatedDate,
};

const eventDetailFields = {
  ...eventFields,
  deposit_received_at: events.depositReceivedAt,
  instructor_id: events.instructorId,
  staff_confirmed_date: events.staffConfirmedDate,
  venue_reservations_confirmed: events.venueReservationsConfirmed,
  loading_dock_reserved: events.loadingDockReserved,
  transportation_needed: events.transportationNeeded,
  shipping_required: events.shippingRequired,
  shipping_type: events.shippingType,
  photos_uploaded: events.photosUploaded,
  followup_email_sent: events.followupEmailSent,
  referral_requested: events.referralRequested,
  linkedin_connection_sent: events.linkedinConnectionSent,
  went_to_competitor: events.wentToCompetitor,
  budget_issue: events.budgetIssue,
  timing_issue: events.timingIssue,
};

function selectEventRows() {
  return requireDb()
    .select(eventFields)
    .from(events)
    .leftJoin(leads, eq(leads.id, eventLeadId))
    .leftJoin(clients, eq(clients.id, events.clientId));
}

/** Events linked to any of the given leads or clients, soonest first. */
export async function eventsLinkedTo(ids: { leadIds?: string[]; clientIds?: string[] }) {
  const conditions: SQL[] = [];
  if (ids.leadIds?.length) {
    conditions.push(inArray(events.leadId, ids.leadIds), inArray(events.sourceLeadId, ids.leadIds));
  }
  if (ids.clientIds?.length) {
    conditions.push(inArray(events.clientId, ids.clientIds));
  }
  if (conditions.length === 0) {
    return [];
  }
  return selectEventRows()
    .where(or(...conditions))
    .orderBy(asc(events.eventDate), asc(events.id));
}

export async function listEvents(query: Query) {
  const stages = queryList(query.status, "status");
  const start = queryDateBound(query.start, "start", "start");
  const end = queryDateBound(query.end, "end", "end");
  assertRange(start, end);
  const page = pageParams(query, 50);

  const conditions: SQL[] = [];
  if (stages.length) {
    // Compare as text so an unknown status matches nothing instead of failing the enum cast.
    conditions.push(inArray(sql`lower(${events.stage}::text)`, stages));
  }
  if (start) {
    conditions.push(gte(events.eventDate, start));
  }
  if (end) {
    conditions.push(lt(events.eventDate, end));
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const db = requireDb();
  const [rows, [{ total }], stageRows] = await Promise.all([
    selectEventRows()
      .where(where)
      .orderBy(asc(events.eventDate), asc(events.id))
      .limit(page.pageSize)
      .offset(page.offset),
    db.select({ total: count() }).from(events).where(where),
    db.selectDistinct({ stage: events.stage }).from(events).orderBy(asc(events.stage)),
  ]);

  return paginated(rows, total, page, {
    status_filter: "status matches stage; case-insensitive; comma-separated for several",
    stages: stageRows.flatMap((row) => (row.stage ? [row.stage] : [])),
  });
}

export async function getEvent(eventId: string) {
  if (!UUID_RE.test(eventId)) {
    throw notFound("Event");
  }
  const [row] = await requireDb()
    .select(eventDetailFields)
    .from(events)
    .leftJoin(leads, eq(leads.id, eventLeadId))
    .leftJoin(clients, eq(clients.id, events.clientId))
    .where(eq(events.id, eventId))
    .limit(1);
  if (!row) {
    throw notFound("Event");
  }
  return { data: row };
}
