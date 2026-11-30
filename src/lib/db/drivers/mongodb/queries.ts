import type { SampleSize } from "@/types/analysis";
import { collectionRef } from "@/lib/mongo-shell/print";
import type { IntrospectionQueries, NativeOp, PreparedQuery } from "../../types";

/**
 * Browser-safe half of the MongoDB driver: this module is bundled for the
 * client through `ddl-registry.ts`, so it must never import `mongodb`.
 *
 * MongoDB has no query text for metadata, so every builder returns a native
 * operation that `introspect.ts` runs through the driver API. Each operation
 * returns rows with the same column names the SQL engines produce, which is
 * why the API routes and pages need no MongoDB-specific code.
 */

/** Field paths are used as-is; there is no identifier quoting in MongoDB. */
export function quoteId(name: string): string {
  return name;
}

/** `db.orders.find({}).limit(100)` — the database comes from the connection. */
export function previewQuery(_schema: string, collection: string, limit: number): string {
  // New editor tabs ask for a preview of no table in particular.
  const target = collection ? collectionRef(collection) : "db.collection";
  return `${target}.find({}).limit(${limit})`;
}

function native(op: string, args?: Record<string, unknown>): PreparedQuery {
  const operation: NativeOp = args ? { op, args } : { op };
  return { sql: "", native: operation };
}

/** For features MongoDB does not have; the capability flags hide their UI. */
const none = () => native("empty");

const coll = (collection: string) => ({ collection });

export const SAMPLE_LIMITS: Record<SampleSize, number> = { small: 1000, medium: 10000, full: 0 };

const NUMERIC_TYPES = new Set(["int", "long", "double", "decimal"]);

/** `dataType` is the list of BSON types seen in the sample, e.g. `int | double`. */
function typesOf(dataType: string): string[] {
  return dataType
    .split("|")
    .map((t) => t.trim())
    .filter((t) => t && t !== "null");
}

export const mongoIntrospection: IntrospectionQueries = {
  listTables: () => native("listTables"),
  listIndexes: () => native("listIndexes"),
  listConstraints: none,
  listStoredProcedures: none,
  schemaColumns: (only) => native("schemaColumns", only ? { collection: only.table } : undefined),
  schemaRoutines: none,
  schemaForeignKeys: none,
  schemaParameters: none,

  spDefinition: none,
  viewDefinition: (_schema, name) => native("viewDefinition", coll(name)),
  listTriggers: none,
  triggerDetails: none,

  rowCountFast: (_schema, table) => native("rowCountFast", coll(table)),
  rowCountExact: (_schema, table) => native("rowCountExact", coll(table)),

  indexInfo: (_schema, table) => native("indexInfo", coll(table)),
  indexSizes: (_schema, table) => native("indexSizes", coll(table)),
  indexUsage: (_schema, table) => native("indexUsage", coll(table)),
  missingIndexes: none,

  tableSizes: () => native("tableSizes"),
  tableSize: (_schema, table) => native("tableSize", coll(table)),

  tableColumns: (_schema, table) => native("tableColumns", coll(table)),
  extendedColumnDetails: none,
  fkDetails: none,

  serverStartTime: () => native("serverStartTime"),
  summaryObjectCounts: () => native("summaryObjectCounts"),
  summaryStorage: () => native("summaryStorage"),
  summaryRowCount: () => native("summaryRowCount"),
  summaryIndexHealth: () => native("summaryIndexHealth"),
  summaryIndexUsage: () => native("summaryIndexUsage"),
  summaryServerInfo: () => native("summaryServerInfo"),

  previewQuery,

  distribution: {
    // The "sample clause" is opaque to the caller; here it is a JSON descriptor
    // that the three builders below turn back into a pipeline prefix. The first
    // N documents are used rather than `$sample`, so that the row count, the
    // statistics and the top values all describe the same documents.
    sampleClause(_schema: string, collection: string, sampleSize: SampleSize): string {
      return JSON.stringify({ collection, limit: SAMPLE_LIMITS[sampleSize] });
    },

    rowCount: (sampleClause) => native("distRowCount", JSON.parse(sampleClause)),

    baseStats: (field, sampleClause, isNumeric) =>
      native("distBaseStats", { ...JSON.parse(sampleClause), field, isNumeric }),

    topValues: (field, sampleClause, totalRows, limit) =>
      native("distTopValues", { ...JSON.parse(sampleClause), field, totalRows, topLimit: limit }),

    isNumericType(dataType) {
      const types = typesOf(dataType);
      return types.length > 0 && types.every((t) => NUMERIC_TYPES.has(t));
    },

    isDateType(dataType) {
      const types = typesOf(dataType);
      return types.length > 0 && types.every((t) => t === "date");
    },
  },
};
