import { asc, desc, eq } from "drizzle-orm";
import { clients, leads } from "../../db/schema/index.js";
import { companyIdSql } from "./companyId.js";
import { eventsLinkedTo } from "./events.js";
import { selectLeadRows } from "./leads.js";
import { UUID_RE, notFound, requireDb } from "./common.js";

/**
 * Client fields exposed to the CDAO gateway. Deliberately excluded: lifetime
 * revenue, average event value, notes, lost intelligence, additional contacts.
 */
const clientFields = {
  id: clients.id,
  name: clients.name,
  company: clients.company,
  company_id: companyIdSql(clients.company),
  email: clients.email,
  phone: clients.phone,
  client_type: clients.clientType,
  is_vip: clients.isVip,
  is_returning: clients.isReturning,
  total_events: clients.totalEvents,
  first_event_date: clients.firstEventDate,
  last_event_date: clients.lastEventDate,
  newsletter_subscribed: clients.newsletterSubscribed,
  created_date: clients.createdDate,
  updated_date: clients.updatedDate,
};

export function selectClientRows() {
  return requireDb().select(clientFields).from(clients);
}

export async function getClient(clientId: string) {
  if (!UUID_RE.test(clientId)) {
    throw notFound("Client");
  }
  const [row] = await selectClientRows().where(eq(clients.id, clientId)).limit(1);
  if (!row) {
    throw notFound("Client");
  }
  const [clientLeads, clientEvents] = await Promise.all([
    selectLeadRows()
      .where(eq(leads.clientId, row.id))
      .orderBy(desc(leads.updatedDate), asc(leads.id)),
    eventsLinkedTo({ clientIds: [row.id] }),
  ]);
  return { data: { ...row, leads: clientLeads, events: clientEvents } };
}
