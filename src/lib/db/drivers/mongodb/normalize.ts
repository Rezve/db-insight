import type { Document } from "mongodb";
import type { ResultColumn } from "../../types";
import type { MongoLib } from "./state";

/**
 * Shapes documents for the data grid, which renders flat rows of scalars.
 *
 * Top-level scalars become plain values. Nested documents and arrays become
 * relaxed Extended JSON text, so they stay readable (and copyable back into a
 * query) instead of rendering as `[object Object]`.
 */

type BsonLike = { _bsontype?: string };

/** BSON type name of a value, using the names `$type` uses. */
export function bsonTypeOf(value: unknown): string {
  if (value === null || value === undefined) return "null";
  switch (typeof value) {
    case "string":
      return "string";
    case "boolean":
      return "bool";
    case "number":
      return Number.isInteger(value) ? "int" : "double";
    case "bigint":
      return "long";
  }
  if (value instanceof Date) return "date";
  if (Array.isArray(value)) return "array";
  if (value instanceof RegExp) return "regex";

  switch ((value as BsonLike)._bsontype) {
    case "ObjectId":
      return "objectId";
    case "Int32":
      return "int";
    case "Double":
      return "double";
    case "Long":
      return "long";
    case "Decimal128":
      return "decimal";
    case "Binary":
      return (value as { sub_type?: number }).sub_type === 4 ? "uuid" : "binData";
    case "Timestamp":
      return "timestamp";
    case "BSONRegExp":
      return "regex";
    case "MinKey":
      return "minKey";
    case "MaxKey":
      return "maxKey";
    case "Code":
      return "javascript";
    case "DBRef":
      return "dbRef";
    case "BSONSymbol":
      return "symbol";
  }
  return "object";
}

const MAX_CELL_CHARS = 20_000;

function clip(text: string): string {
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

/** A single grid cell: scalars as values, structures as JSON text. */
export function toCell(lib: MongoLib, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }

  switch ((value as BsonLike)._bsontype) {
    case "ObjectId":
      return (value as { toHexString(): string }).toHexString();
    case "Int32":
    case "Double":
      // Through the number branch, so NaN and Infinity become text.
      return toCell(lib, (value as { valueOf(): number }).valueOf());
    case "Long": {
      const long = value as { toString(): string; toNumber(): number };
      const n = long.toNumber();
      return Number.isSafeInteger(n) ? n : long.toString();
    }
    case "Decimal128":
      return (value as { toString(): string }).toString();
    case "Binary": {
      const binary = value as { sub_type: number; toUUID(): { toString(): string }; toString(enc: string): string };
      if (binary.sub_type === 4) {
        try {
          return binary.toUUID().toString();
        } catch {
          // Not 16 bytes; fall through to base64.
        }
      }
      return clip(binary.toString("base64"));
    }
    case "BSONRegExp": {
      const re = value as { pattern: string; options: string };
      return `/${re.pattern}/${re.options}`;
    }
  }
  if (value instanceof RegExp) return String(value);

  try {
    return clip(lib.BSON.EJSON.stringify(value as Document, { relaxed: true }));
  } catch {
    return clip(String(value));
  }
}

/** A value shown as one line of text, for top-value lists and summaries. */
export function toDisplayString(lib: MongoLib, value: unknown): string {
  const cell = toCell(lib, value);
  return cell === null ? "(null)" : String(cell);
}

export interface ShapedRows {
  columns: ResultColumn[];
  rows: Record<string, unknown>[];
}

/**
 * Rows keyed by the union of top-level fields, in first-seen order with `_id`
 * first. A column's type is the BSON type seen, or `mixed` when several were.
 */
export function shapeDocuments(lib: MongoLib, docs: Document[]): ShapedRows {
  const types = new Map<string, string>();
  for (const doc of docs) {
    for (const key of Object.keys(doc)) {
      const type = bsonTypeOf(doc[key]);
      const seen = types.get(key);
      if (seen === undefined) types.set(key, type);
      else if (type !== "null" && seen !== type) types.set(key, seen === "null" ? type : "mixed");
    }
  }

  const names = [...types.keys()];
  if (types.has("_id")) {
    names.splice(names.indexOf("_id"), 1);
    names.unshift("_id");
  }

  const rows = docs.map((doc) => {
    const row: Record<string, unknown> = {};
    // A field missing from this document is shown as null, like a SQL NULL.
    for (const name of names) row[name] = toCell(lib, doc[name]);
    return row;
  });

  return { columns: names.map((name) => ({ name, dataType: types.get(name) ?? "null" })), rows };
}

const MAX_DOCUMENTS_CHARS = 16_000_000;

/**
 * The documents themselves, for the JSON and tree views. Canonical Extended
 * JSON, because the relaxed form rounds large longs and hides number types.
 * A document that does not fit the size budget becomes null instead of being cut.
 */
export function serializeDocuments(lib: MongoLib, docs: Document[]): (Record<string, unknown> | null)[] {
  let used = 0;
  return docs.map((doc) => {
    const serialized = lib.BSON.EJSON.serialize(doc, { relaxed: false }) as Record<string, unknown>;
    const size = JSON.stringify(serialized).length;
    if (used + size > MAX_DOCUMENTS_CHARS) return null;
    used += size;
    return serialized;
  });
}

/** A single-row result, used for counts and write acknowledgements. */
export function shapeSummary(lib: MongoLib, summary: Record<string, unknown>): ShapedRows {
  return shapeDocuments(lib, [summary as Document]);
}
