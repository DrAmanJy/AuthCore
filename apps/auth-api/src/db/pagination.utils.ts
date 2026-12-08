import type { FindManyOptions, PaginatedResult } from "../types/pagination.types.js";

export function clampPaginationLimit(
  options?: FindManyOptions,
  defaultLimit = 20,
): number {
  return Math.min(Math.max(options?.limit ?? defaultLimit, 1), 100);
}

export function buildPaginatedResult<TRecord, TDomain extends { id: string }>(
  records: TRecord[],
  limit: number,
  mapper: (record: TRecord) => TDomain,
): PaginatedResult<TDomain> {
  const hasNextPage = records.length > limit;
  const pagedRecords = hasNextPage ? records.slice(0, limit) : records;
  const items = pagedRecords.map(mapper);
  const nextCursor = hasNextPage ? (items.at(-1)?.id ?? null) : null;

  return {
    items,
    nextCursor,
  };
}
