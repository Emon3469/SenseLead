/**
 * Pagination helpers.
 *
 * All list endpoints share the same `{ page, limit }` -> `{ page, limit, skip }`
 * contract so that clients can rely on one consistent shape.
 */
import { z } from 'zod';

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type PaginationQuery = z.infer<typeof paginationSchema>;

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface Paginated<T> {
  items: T[];
  meta: PaginationMeta;
}

/** Converts a validated pagination query into MongoDB skip/limit options. */
export function toSkipLimit(query: PaginationQuery): { skip: number; limit: number } {
  return { skip: (query.page - 1) * query.limit, limit: query.limit };
}

/** Builds the pagination metadata block returned alongside every list response. */
export function buildPaginationMeta(query: PaginationQuery, total: number): PaginationMeta {
  const totalPages = total === 0 ? 0 : Math.ceil(total / query.limit);
  return {
    page: query.page,
    limit: query.limit,
    total,
    totalPages,
    hasNext: query.page < totalPages,
    hasPrev: query.page > 1,
  };
}

/** Wraps a list of items in the standard paginated envelope. */
export function paginate<T>(items: T[], query: PaginationQuery, total: number): Paginated<T> {
  return { items, meta: buildPaginationMeta(query, total) };
}
