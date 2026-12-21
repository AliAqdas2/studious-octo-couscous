import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * The CRM has no companies table: "company" is free text on leads and clients.
 * A company is identified by its normalized name (whitespace collapsed, trimmed,
 * lower-cased) and company_id = "co_" + the first 16 hex chars of its md5.
 * Every company ID must be derived through these helpers so all endpoints agree.
 */
export const COMPANY_ID_RE = /^co_[0-9a-f]{16}$/;

/** Display form of a company name: whitespace collapsed and trimmed; null when blank. */
export function companyNameSql(expr: SQLWrapper): SQL<string | null> {
  return sql<string | null>`nullif(trim(regexp_replace(${expr}, '[[:space:]]+', ' ', 'g')), '')`;
}

export function companyIdSql(expr: SQLWrapper): SQL<string | null> {
  return sql<string | null>`('co_' || left(md5(lower(${companyNameSql(expr)})), 16))`;
}
