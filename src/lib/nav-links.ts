import type { TriggerInfo } from "@/types/db";

/**
 * Dashboard URLs for database objects, shared by the sidebar and the global
 * search so both always link to the same place.
 */

const enc = encodeURIComponent;

export type TableTab = "schema" | "indexes";

export function tableHref(
  fullName: string,
  tab: TableTab = "schema",
  focus?: { column?: string | null; index?: string | null }
): string {
  const params = new URLSearchParams({ tab });
  if (focus?.column) params.set("column", focus.column);
  if (focus?.index) params.set("index", focus.index);
  return `/dashboard/tables/${enc(fullName)}?${params.toString()}`;
}

export function viewHref(fullName: string): string {
  return `/dashboard/views/${enc(fullName)}`;
}

export function procedureHref(fullName: string): string {
  return `/dashboard/procedures/${enc(fullName)}`;
}

// Schema, table and trigger as separate path segments: names may contain dots.
export function triggerHref(t: Pick<TriggerInfo, "schema" | "tableName" | "name">): string {
  return `/dashboard/triggers/${[t.schema, t.tableName, t.name].map(enc).join("/")}`;
}
