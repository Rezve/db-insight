/**
 * The methods the shell executor understands, shared by the executor, the
 * read-only guard and editor autocomplete so the three cannot drift apart.
 */

export type MethodKind = "read" | "write" | "index";

export interface MethodInfo {
  kind: MethodKind;
  /** Signature shown in autocomplete. */
  signature: string;
  doc: string;
}

export const COLLECTION_METHODS: Record<string, MethodInfo> = {
  find: { kind: "read", signature: "find(filter, projection)", doc: "Documents matching the filter." },
  findOne: { kind: "read", signature: "findOne(filter, projection)", doc: "The first matching document." },
  aggregate: { kind: "read", signature: "aggregate([stages], options)", doc: "Runs an aggregation pipeline." },
  countDocuments: { kind: "read", signature: "countDocuments(filter)", doc: "Exact count of matching documents." },
  count: { kind: "read", signature: "count(filter)", doc: "Count of matching documents." },
  estimatedDocumentCount: {
    kind: "read",
    signature: "estimatedDocumentCount()",
    doc: "Fast count from collection metadata.",
  },
  distinct: { kind: "read", signature: "distinct(field, filter)", doc: "Distinct values of a field." },
  getIndexes: { kind: "read", signature: "getIndexes()", doc: "Indexes on the collection." },
  stats: { kind: "read", signature: "stats()", doc: "Storage statistics for the collection." },

  insertOne: { kind: "write", signature: "insertOne(document)", doc: "Inserts one document." },
  insertMany: { kind: "write", signature: "insertMany([documents], options)", doc: "Inserts several documents." },
  updateOne: { kind: "write", signature: "updateOne(filter, update, options)", doc: "Updates the first match." },
  updateMany: { kind: "write", signature: "updateMany(filter, update, options)", doc: "Updates every match." },
  replaceOne: { kind: "write", signature: "replaceOne(filter, document, options)", doc: "Replaces the first match." },
  deleteOne: { kind: "write", signature: "deleteOne(filter)", doc: "Deletes the first match." },
  deleteMany: { kind: "write", signature: "deleteMany(filter)", doc: "Deletes every match." },

  createIndex: { kind: "index", signature: "createIndex(keys, options)", doc: "Creates an index." },
  dropIndex: { kind: "index", signature: "dropIndex(nameOrKeys)", doc: "Drops an index." },
};

export const DATABASE_METHODS: Record<string, MethodInfo> = {
  getCollectionNames: { kind: "read", signature: "getCollectionNames()", doc: "Names of all collections." },
  getCollectionInfos: { kind: "read", signature: "getCollectionInfos()", doc: "Collections with their options." },
  stats: { kind: "read", signature: "stats()", doc: "Storage statistics for the database." },
};

/** Chained calls accepted after `find()`. */
export const CURSOR_MODIFIERS: Record<string, string> = {
  sort: "sort({ field: 1 })",
  limit: "limit(n)",
  skip: "skip(n)",
  project: "project({ field: 1 })",
  projection: "projection({ field: 1 })",
  hint: "hint(indexNameOrKeys)",
  collation: "collation({ locale: \"en\" })",
  maxTimeMS: "maxTimeMS(ms)",
  comment: "comment(\"text\")",
  count: "count()",
  explain: "explain(\"executionStats\")",
  // Accepted so pasted mongosh snippets run; they have no effect here.
  toArray: "toArray()",
  pretty: "pretty()",
  batchSize: "batchSize(n)",
};

/** Modifiers that change nothing about what is executed. */
export const NOOP_MODIFIERS: ReadonlySet<string> = new Set(["toArray", "pretty", "batchSize"]);

/**
 * Aggregation stages allowed for read-only callers. An allowlist, so a stage
 * added to MongoDB later is rejected until someone decides it is safe.
 * `$out` and `$merge` write; `$currentOp`, `$listSessions`, `$changeStream`
 * and `$planCacheStats` expose server state beyond the connected database.
 */
export const READ_ONLY_STAGES: ReadonlySet<string> = new Set([
  "$match",
  "$project",
  "$group",
  "$sort",
  "$limit",
  "$skip",
  "$unwind",
  "$lookup",
  "$graphLookup",
  "$addFields",
  "$set",
  "$unset",
  "$count",
  "$facet",
  "$bucket",
  "$bucketAuto",
  "$sortByCount",
  "$replaceRoot",
  "$replaceWith",
  "$sample",
  "$unionWith",
  "$redact",
  "$geoNear",
  "$densify",
  "$fill",
  "$setWindowFields",
  "$search",
  "$searchMeta",
  "$vectorSearch",
  "$indexStats",
  "$collStats",
]);

/** Operators that run server-side JavaScript; rejected at any depth for read-only callers. */
export const FORBIDDEN_OPERATORS: ReadonlySet<string> = new Set([
  "$where",
  "$function",
  "$accumulator",
  "$out",
  "$merge",
]);

export const QUERY_OPERATORS = [
  "$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin",
  "$and", "$or", "$nor", "$not",
  "$exists", "$type", "$regex", "$options", "$expr",
  "$all", "$elemMatch", "$size", "$mod", "$text",
];

export const UPDATE_OPERATORS = [
  "$set", "$unset", "$inc", "$mul", "$min", "$max", "$rename", "$setOnInsert", "$currentDate",
  "$push", "$pull", "$addToSet", "$pop", "$pullAll",
];

export const GROUP_OPERATORS = ["$sum", "$avg", "$min", "$max", "$first", "$last", "$push", "$addToSet", "$count"];
