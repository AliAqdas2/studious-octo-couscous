import { asc, desc, sql } from "drizzle-orm";
import { clients, leads } from "../../db/schema/index.js";
import { selectClientRows } from "./clients.js";
import { COMPANY_ID_RE, companyIdSql, companyNameSql } from "./companyId.js";
import { eventsLinkedTo } from "./events.js";
import { selectLeadRows } from "./leads.js";
import {
  notFound,
  pageParams,
  paginated,
  queryString,
  requireDb,
  type Query,
} from "./common.js";

interface CompanyRow {
  company_id: string;
  name: string;
  lead_count: number;
  client_count: number;
  first_seen_at: Date;
  last_activity_at: Date;
}

/**
 * SQL defining a `companies` CTE: one row per company, aggregated from every
 * lead and client that names it. With `search`, keeps companies where any
 * spelling contains the search text (case-insensitive).
 */
function companiesCte(search?: string) {
  const pattern = search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : null;
  const nameFilter = pattern ? sql`having bool_or(name ilike ${pattern})` : sql``;
  return sql`
    with company_mentions as (
      select ${companyIdSql(leads.company)} as company_id,
             ${companyNameSql(leads.company)} as name,
             'lead' as kind,
             ${leads.createdDate} as created_date,
             ${leads.updatedDate} as updated_date
        from ${leads}
       where ${companyNameSql(leads.company)} is not null
      union all
      select ${companyIdSql(clients.company)},
             ${companyNameSql(clients.company)},
             'client',
             ${clients.createdDate},
             ${clients.updatedDate}
        from ${clients}
       where ${companyNameSql(clients.company)} is not null
    ),
    companies as (
      select company_id,
             mode() within group (order by name) as name,
             (count(*) filter (where kind = 'lead'))::int as lead_count,
             (count(*) filter (where kind = 'client'))::int as client_count,
             min(created_date) as first_seen_at,
             max(updated_date) as last_activity_at
        from company_mentions
       group by company_id
       ${nameFilter}
    )
  `;
}

export async function listCompanies(query: Query) {
  const search = queryString(query.query, "query");
  const page = pageParams(query, 100);
  const db = requireDb();
  const cte = companiesCte(search);

  const [rows, totals] = await Promise.all([
    db.execute(sql`${cte} select * from companies order by lower(name), company_id limit ${page.pageSize} offset ${page.offset}`),
    db.execute(sql`${cte} select count(*)::int as total from companies`),
  ]);

  const total = Number((totals as unknown as Array<{ total: number }>)[0]?.total ?? 0);
  return paginated(rows as unknown as CompanyRow[], total, page);
}

export async function getCompany(companyId: string) {
  if (!COMPANY_ID_RE.test(companyId)) {
    throw notFound("Company");
  }
  const db = requireDb();
  const [company] = (await db.execute(
    sql`${companiesCte()} select * from companies where company_id = ${companyId}`
  )) as unknown as CompanyRow[];
  if (!company) {
    throw notFound("Company");
  }

  const [companyLeads, companyClients] = await Promise.all([
    selectLeadRows()
      .where(sql`${companyIdSql(leads.company)} = ${companyId}`)
      .orderBy(desc(leads.updatedDate), asc(leads.id)),
    selectClientRows()
      .where(sql`${companyIdSql(clients.company)} = ${companyId}`)
      .orderBy(desc(clients.updatedDate), asc(clients.id)),
  ]);
  const companyEvents = await eventsLinkedTo({
    leadIds: companyLeads.map((lead) => lead.id),
    clientIds: companyClients.map((client) => client.id),
  });

  return {
    data: {
      ...company,
      event_count: companyEvents.length,
      leads: companyLeads,
      clients: companyClients,
      events: companyEvents,
    },
  };
}
