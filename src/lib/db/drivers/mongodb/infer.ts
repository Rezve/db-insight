import type { Document } from "mongodb";
import { bsonTypeOf } from "./normalize";

/**
 * Schema inference by sampling.
 *
 * A collection has no declared schema, so the app shows what a sample of
 * documents actually contains: each field path, the BSON types seen there and
 * the share of sampled documents that have it. This is evidence, not a
 * contract — a field absent from the sample can still exist.
 */

export interface InferredField {
  /** Dotted path, e.g. `address.city`. */
  path: string;
  /** Distinct BSON types seen, most common first. `null` is listed last. */
  types: string[];
  /** Sampled documents that contain the field. */
  count: number;
  sawNull: boolean;
}

export interface InferredSchema {
  fields: InferredField[];
  sampleSize: number;
}

/** Nested documents deeper than this are reported as a single `object` field. */
const MAX_DEPTH = 4;
/** Collections with wildly varying keys would otherwise produce endless rows. */
const MAX_FIELDS = 500;

interface Accumulator {
  types: Map<string, number>;
  count: number;
}

function isPlainDocument(value: unknown): value is Document {
  return bsonTypeOf(value) === "object";
}

export function inferSchema(docs: Document[]): InferredSchema {
  const fields = new Map<string, Accumulator>();

  const visit = (doc: Document, prefix: string, depth: number) => {
    for (const key of Object.keys(doc)) {
      const path = prefix ? `${prefix}.${key}` : key;
      const value = doc[key];

      let acc = fields.get(path);
      if (!acc) {
        if (fields.size >= MAX_FIELDS) continue;
        acc = { types: new Map(), count: 0 };
        fields.set(path, acc);
      }
      acc.count++;
      const type = bsonTypeOf(value);
      acc.types.set(type, (acc.types.get(type) ?? 0) + 1);

      // Arrays are reported as `array` and not expanded: their elements are not
      // addressable as a single column.
      if (depth < MAX_DEPTH && isPlainDocument(value)) visit(value, path, depth + 1);
    }
  };

  for (const doc of docs) visit(doc, "", 0);

  const result: InferredField[] = [];
  for (const [path, acc] of fields) {
    const types = [...acc.types.entries()]
      .filter(([type]) => type !== "null")
      .sort((a, b) => b[1] - a[1])
      .map(([type]) => type);
    const sawNull = acc.types.has("null");
    if (sawNull) types.push("null");
    result.push({ path, types, count: acc.count, sawNull });
  }

  // `_id` first; otherwise the order fields were first seen in.
  const idIndex = result.findIndex((f) => f.path === "_id");
  if (idIndex > 0) result.unshift(...result.splice(idIndex, 1));

  return { fields: result, sampleSize: docs.length };
}

/** `int | double`; a field only ever seen as null is reported as `null`. */
export function describeTypes(field: InferredField): string {
  const real = field.types.filter((t) => t !== "null");
  return real.length > 0 ? real.join(" | ") : "null";
}

/** Share of sampled documents containing the field, as a percentage. */
export function frequencyOf(field: InferredField, sampleSize: number): number {
  if (sampleSize <= 0) return 0;
  // A nested field can be counted at most once per document, so this is ≤ 100.
  return Math.min(100, Math.round((field.count / sampleSize) * 10000) / 100);
}
