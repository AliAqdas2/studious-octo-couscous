import { getDb } from "../../db/index.js";
import { AppError } from "../../lib/errors.js";

export type Query = Record<string, unknown>;

export interface PageParams {
  page: number;
  pageSize: number;
  offset: number;
}

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_PAGE = 1_000_000;
const MAX_PAGE_SIZE = 200;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

export function requireDb() {
  const db = getDb();
  if (!db) {
    throw new AppError("Database is not configured", 503);
  }
  return db;
}

export function notFound(resource: string): AppError {
  return new AppError(`${resource} not found`, 404);
}

/** One query parameter as a trimmed string; repeated parameters are comma-joined. */
export function queryString(value: unknown, name: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    return value.trim() || undefined;
  }
  if (Array.isArray(value) && value.every((part) => typeof part === "string")) {
    return value.join(",").trim() || undefined;
  }
  throw new AppError(`${name} must be a string`, 400);
}

/** Comma-separated values, lower-cased and de-duplicated for case-insensitive matching. */
export function queryList(value: unknown, name: string): string[] {
  const raw = queryString(value, name);
  if (!raw) {
    return [];
  }
  const parts = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(parts)];
}

function queryPositiveInt(value: unknown, name: string, max: number): number | undefined {
  const raw = queryString(value, name);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || parsed < 1 || parsed > max) {
    throw new AppError(`${name} must be an integer from 1 to ${max}`, 400);
  }
  return parsed;
}

export function pageParams(query: Query, defaultPageSize: number): PageParams {
  const page = queryPositiveInt(query.page, "page", MAX_PAGE) ?? 1;
  const pageSize =
    queryPositiveInt(query.page_size, "page_size", MAX_PAGE_SIZE) ?? defaultPageSize;
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function paginated<T>(
  data: T[],
  total: number,
  page: PageParams,
  meta?: Record<string, unknown>
) {
  const totalPages = Math.ceil(total / page.pageSize);
  return {
    data,
    pagination: {
      page: page.page,
      page_size: page.pageSize,
      total,
      total_pages: totalPages,
      has_more: page.page < totalPages,
    },
    ...(meta ? { meta } : {}),
  };
}

function invalidDate(name: string): AppError {
  return new AppError(
    `${name} must be YYYY-MM-DD or an ISO-8601 timestamp with timezone`,
    400
  );
}

/**
 * Parses a date range bound: YYYY-MM-DD (UTC) or an ISO-8601 timestamp with
 * timezone. End bounds are returned exclusive, so a bare end date covers that
 * whole day; callers compare with gte(start) and lt(end).
 */
export function queryDateBound(
  value: unknown,
  name: string,
  bound: "start" | "end"
): Date | undefined {
  const raw = queryString(value, name);
  if (raw === undefined) {
    return undefined;
  }

  let date: Date;
  if (DATE_ONLY_RE.test(raw)) {
    date = new Date(`${raw}T00:00:00.000Z`);
    // Rejects impossible dates such as 2026-02-31, which Date silently rolls over.
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
      throw invalidDate(name);
    }
    if (bound === "end") {
      date.setUTCDate(date.getUTCDate() + 1);
    }
  } else if (DATE_TIME_RE.test(raw)) {
    date = new Date(raw);
    if (Number.isNaN(date.getTime())) {
      throw invalidDate(name);
    }
    if (bound === "end") {
      date = new Date(date.getTime() + 1);
    }
  } else {
    throw invalidDate(name);
  }

  const year = date.getUTCFullYear();
  if (year < 1900 || year > 2999) {
    throw invalidDate(name);
  }
  return date;
}

export function assertRange(start: Date | undefined, end: Date | undefined): void {
  if (start && end && start.getTime() >= end.getTime()) {
    throw new AppError("start must be before end", 400);
  }
}
