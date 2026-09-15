import { and, asc, count, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import { leads, users } from "../../db/schema/index.js";
import { companyIdSql } from "./companyId.js";
import { eventsLinkedTo } from "./events.js";
import {
  UUID_RE,
  notFound,
  pageParams,
  paginated,
  queryDateBound,
  queryList,
  requireDb,
  type Query,
} from "./common.js";

/**
 * Lead fields exposed to the CDAO gateway. Deliberately excluded: notes, lost
 * reason, AI flag reason, survey answers, additional contacts (free text/JSON),
 * deposit number and amount, Gmail thread IDs.
 */
const leadFields = {
  id: leads.id,
  name: leads.name,
  title: leads.title,
  company: leads.company,
  company_id: companyIdSql(leads.company),
  email: leads.email,
  phone: leads.phone,
  stage: leads.stage,
  channel: leads.channel,
  source: leads.source,
  referral_source: leads.referralSource,
  inquiry_type: leads.inquiryType,
  client_type: leads.clientType,
  is_priority: leads.isPriority,
  priority_tag: leads.priorityTag,
  headcount_estimate: leads.headcountEstimate,
  event_type_interest: leads.eventTypeInterest,
  event_format: leads.eventFormat,
  preferred_date: leads.preferredDate,
  meeting_date: leads.meetingDate,
  last_contact_date: leads.lastContactDate,
  venue: leads.venue,
  assigned_sales_rep_id: leads.assignedSalesRep,
  assigned_sales_rep_name: users.fullName,
  client_id: leads.clientId,
  event_id: sql<string | null>`coalesce(${leads.linkedEventId}, ${leads.convertedToEventId})`,
  is_returning_client: leads.isReturningClient,
  created_date: leads.createdDate,
  updated_date: leads.updatedDate,
};

const leadDetailFields = {
  ...leadFields,
  venue_mode: leads.venueMode,
  referral_source_other: leads.referralSourceOther,
  proposed_meeting_date: leads.proposedMeetingDate,
  awaiting_meeting_confirmation: leads.awaitingMeetingConfirmation,
  survey_sent: leads.surveySent,
  survey_sent_date: leads.surveySentDate,
  survey_responded: leads.surveyResponded,
  followup_sale_confirmed: leads.followupSaleConfirmed,
  followup_client_type: leads.followupClientType,
  followup_warmth_scale: leads.followupWarmthScale,
  followup_response_eta: leads.followupResponseEta,
  followup_next_date: leads.followupNextDate,
  followup_contract_required: leads.followupContractRequired,
  lost_ok_to_contact: leads.lostOkToContact,
};

export function selectLeadRows() {
  return requireDb()
    .select(leadFields)
    .from(leads)
    .leftJoin(users, eq(users.id, leads.assignedSalesRep));
}

export async function listLeads(query: Query) {
  const stages = queryList(query.status, "status");
  const updatedSince = queryDateBound(query.updated_since, "updated_since", "start");
  const page = pageParams(query, 50);

  const conditions: SQL[] = [];
  if (stages.length) {
    conditions.push(inArray(sql`lower(${leads.stage})`, stages));
  }
  if (updatedSince) {
    conditions.push(gte(leads.updatedDate, updatedSince));
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const db = requireDb();
  const [rows, [{ total }], stageRows] = await Promise.all([
    selectLeadRows()
      .where(where)
      .orderBy(desc(leads.updatedDate), asc(leads.id))
      .limit(page.pageSize)
      .offset(page.offset),
    db.select({ total: count() }).from(leads).where(where),
    db.selectDistinct({ stage: leads.stage }).from(leads).orderBy(asc(leads.stage)),
  ]);

  return paginated(rows, total, page, {
    status_filter: "status matches stage; case-insensitive; comma-separated for several",
    stages: stageRows.flatMap((row) => (row.stage ? [row.stage] : [])),
  });
}

export async function getLead(leadId: string) {
  if (!UUID_RE.test(leadId)) {
    throw notFound("Lead");
  }
  const [row] = await requireDb()
    .select(leadDetailFields)
    .from(leads)
    .leftJoin(users, eq(users.id, leads.assignedSalesRep))
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!row) {
    throw notFound("Lead");
  }
  const linkedEvents = await eventsLinkedTo({ leadIds: [row.id] });
  return { data: { ...row, events: linkedEvents } };
}
