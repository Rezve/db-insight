/**
 * Splits a `schema.name` reference at the FIRST dot and keeps the remainder.
 *
 * Schema names (and MongoDB database names, which fill the schema slot there)
 * cannot contain dots, but object names can: `audit.events` is a legal MongoDB
 * collection. `split(".", 2)` would silently drop everything after the second
 * dot.
 */
export function splitTableRef(ref: string, defaultSchema = ""): [schema: string, name: string] {
  const dot = ref.indexOf(".");
  if (dot < 0) return [defaultSchema, ref];
  return [ref.slice(0, dot), ref.slice(dot + 1)];
}
