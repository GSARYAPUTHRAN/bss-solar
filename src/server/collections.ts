import { istDateOf } from "@/lib/domain/dates";
import {
  collectionRows,
  collectionSummary,
  filterCollections,
  sortCollections,
  type CollectionFilters,
  type CollectionRow,
  type CollectionSummary,
} from "@/lib/domain/collections";
import { periodFigures, prepareReportData } from "@/lib/domain/reports";
import { stillToCollect, type ToCollect } from "@/lib/domain/to-collect";
import { collectionsRepository } from "@/server/data/collections.repository";

/** A follow-up's India day, from its timestamp. */
export const loggedOn = (createdAt: string) => istDateOf(createdAt);

export interface CollectionDesk {
  today: string;
  summary: CollectionSummary;
  /** By coordinator (each sale's balance split between its people, as on Reports). */
  toCollect: ToCollect;
  /** Every row the filters keep, in the chosen order. */
  matching: CollectionRow[];
}

/**
 * The collection desk for `today` (IST) under `filters`: the same sales and
 * "Still to collect" figure as the Reports page, this month's net collected,
 * and the rows the filters keep. Callers check the office role first.
 */
export async function loadCollectionDesk(
  filters: CollectionFilters,
  today: string,
): Promise<CollectionDesk> {
  const monthStart = `${today.slice(0, 7)}-01`;
  const { data, followups } = await collectionsRepository.load(monthStart, today);
  const toCollect = stillToCollect(data.sales, today);
  const rows = collectionRows(data.sales, followups, today);
  const collected = periodFigures(prepareReportData(data), { from: monthStart, to: today })
    .collections.net;
  return {
    today,
    summary: collectionSummary(toCollect, rows, collected, today, loggedOn),
    toCollect,
    matching: sortCollections(filterCollections(rows, filters, today, loggedOn), filters.sort),
  };
}
