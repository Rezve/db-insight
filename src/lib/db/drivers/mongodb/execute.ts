import type { Document } from "mongodb";
import type { Call, Statement, Value } from "@/lib/mongo-shell/ast";
import { assertStatementReadOnly } from "@/lib/mongo-shell/guard";
import {
  COLLECTION_METHODS,
  CURSOR_MODIFIERS,
  DATABASE_METHODS,
  NOOP_MODIFIERS,
} from "@/lib/mongo-shell/methods";
import { parseScript } from "@/lib/mongo-shell/parser";
import type { NeutralResult, PlanMode, PlanResult } from "../../types";
import { materialize, materializeDocument } from "./materialize";
import { serializeDocuments, shapeDocuments, shapeSummary } from "./normalize";
import type { MongoPoolState } from "./state";

/**
 * Runs parsed shell statements through the driver API.
 *
 * Every method is handled explicitly: there is no `runCommand` escape hatch
 * and no dynamic dispatch on the method name, so what a statement can do is
 * exactly what is written in this file.
 */

export interface RunOptions {
  /** Stop reading after this many documents. */
  maxRows?: number;
  timeoutMs?: number;
  /** Refuse anything the read-only guard would refuse. */
  readOnly?: boolean;
}

/** Applies when a caller sets no limit, so a stray `find({})` cannot exhaust memory. */
const DEFAULT_MAX_ROWS = 50_000;

function fail(message: string): never {
  throw new Error(message);
}

function result(shaped: { columns: NeutralResult["columns"]; rows: NeutralResult["rows"] }, affected?: number): NeutralResult {
  return {
    columns: shaped.columns,
    rows: shaped.rows,
    rowsAffected: [affected ?? shaped.rows.length],
    messages: [],
  };
}

/** Reads at most `cap` documents and always releases the cursor. */
async function drain(cursor: AsyncIterable<Document> & { close(): Promise<void> }, cap: number): Promise<Document[]> {
  const docs: Document[] = [];
  try {
    for await (const doc of cursor) {
      docs.push(doc);
      if (docs.length >= cap) break;
    }
  } finally {
    await cursor.close().catch(() => {});
  }
  return docs;
}

function numberOf(call: Call, { min = 0 }: { min?: number } = {}): number {
  const arg = call.args[0];
  if (!arg || arg.t !== "num" || !Number.isFinite(arg.v) || arg.v < min) {
    fail(`${call.name}() expects a number${min === 0 ? " of 0 or more" : ""}`);
  }
  return Math.floor((arg as { v: number }).v);
}

/** Keeps only known option keys, so an options object cannot smuggle in behaviour. */
function pick(options: Document, allowed: string[]): Document {
  const out: Document = {};
  for (const key of allowed) if (key in options) out[key] = options[key];
  return out;
}

interface CursorSettings {
  sort?: Document;
  limit?: number;
  skip?: number;
  projection?: Document;
  hint?: unknown;
  collation?: Document;
  maxTimeMS?: number;
  comment?: unknown;
  count: boolean;
  explain?: string;
}

function readModifiers(s: MongoPoolState, statement: Statement, method: string): CursorSettings {
  const settings: CursorSettings = { count: false, explain: statement.explain };
  const cursorMethod = method === "find" || method === "findOne";

  for (const modifier of statement.modifiers) {
    const { name, args } = modifier;
    if (!(name in CURSOR_MODIFIERS)) fail(`Unknown method ${name}()`);
    if (NOOP_MODIFIERS.has(name)) continue;

    if (name === "explain") {
      const verbosity = args[0];
      if (verbosity && verbosity.t !== "str") fail('explain() takes a verbosity such as "executionStats"');
      settings.explain = verbosity?.t === "str" ? verbosity.v : "queryPlanner";
      continue;
    }
    if (name === "maxTimeMS") {
      settings.maxTimeMS = numberOf(modifier, { min: 1 });
      continue;
    }
    if (!cursorMethod) fail(`${name}() can only follow find()`);

    switch (name) {
      case "sort":
        settings.sort = materializeDocument(s.lib, args[0], "sort()");
        break;
      case "limit":
        settings.limit = numberOf(modifier);
        break;
      case "skip":
        settings.skip = numberOf(modifier);
        break;
      case "project":
      case "projection":
        settings.projection = materializeDocument(s.lib, args[0], `${name}()`);
        break;
      case "hint":
        settings.hint = args[0] ? materialize(s.lib, args[0]) : undefined;
        break;
      case "collation":
        settings.collation = materializeDocument(s.lib, args[0], "collation()");
        break;
      case "comment":
        settings.comment = args[0] ? materialize(s.lib, args[0]) : undefined;
        break;
      case "count":
        settings.count = true;
        break;
    }
  }
  return settings;
}

function pipelineOf(s: MongoPoolState, value: Value | undefined): Document[] {
  if (!value || value.t !== "arr") fail("aggregate() expects an array of stages, e.g. aggregate([{ $match: {} }])");
  return (value as { items: Value[] }).items.map((stage) => materializeDocument(s.lib, stage, "Each stage"));
}

function lastStageName(pipeline: Document[]): string | undefined {
  const last = pipeline[pipeline.length - 1];
  return last ? Object.keys(last)[0] : undefined;
}

const writesOutput = (pipeline: Document[]) => {
  const name = lastStageName(pipeline);
  return name === "$out" || name === "$merge";
};

const ejson = (s: MongoPoolState, value: unknown) =>
  s.lib.BSON.EJSON.stringify(value as Document, undefined, 2, { relaxed: true });

async function runCollectionStatement(
  s: MongoPoolState,
  statement: Statement,
  options: RunOptions
): Promise<NeutralResult> {
  const name = statement.collection as string;
  const { method, args } = statement;
  const lib = s.lib;
  const collection = s.db.collection(name);
  const cap = options.maxRows ?? DEFAULT_MAX_ROWS;

  if (!(method in COLLECTION_METHODS)) {
    fail(
      `Unsupported method ${method}(). Supported: ${Object.keys(COLLECTION_METHODS).join(", ")}`
    );
  }

  const settings = readModifiers(s, statement, method);
  const maxTimeMS = settings.maxTimeMS ?? options.timeoutMs;
  const timed = maxTimeMS ? { maxTimeMS } : {};
  const doc = (index: number, what: string) => materializeDocument(lib, args[index], what);
  const optionsArg = (index: number, allowed: string[]) =>
    args[index] ? pick(doc(index, `${method}() options`), allowed) : {};

  /** A result of real documents, which the UI can also show unflattened. */
  const documentResult = (docs: Document[]): NeutralResult => ({
    ...result(shapeDocuments(lib, docs)),
    // Read-only callers (MCP) only use the flat rows.
    ...(options.readOnly ? {} : { documents: serializeDocuments(lib, docs) }),
  });

  switch (method) {
    case "find":
    case "findOne": {
      const filter = doc(0, "The filter");
      const extra = optionsArg(2, ["sort", "limit", "skip", "hint", "collation", "maxTimeMS", "comment", "projection"]);
      const projection = settings.projection ?? (args[1] ? doc(1, "The projection") : extra.projection);

      if (settings.count) {
        const count = await collection.countDocuments(filter, {
          ...timed,
          ...(settings.skip ? { skip: settings.skip } : {}),
          ...(settings.limit ? { limit: settings.limit } : {}),
        });
        return result(shapeSummary(lib, { count }));
      }

      const userLimit = method === "findOne" ? 1 : settings.limit ?? extra.limit;
      const cursor = collection.find(filter, {
        ...extra,
        ...timed,
        ...(projection ? { projection } : {}),
        ...(settings.sort ? { sort: settings.sort as never } : {}),
        ...(settings.skip ? { skip: settings.skip } : {}),
        ...(settings.hint !== undefined ? { hint: settings.hint as never } : {}),
        ...(settings.collation ? { collation: settings.collation as never } : {}),
        ...(settings.comment !== undefined ? { comment: settings.comment } : {}),
        // Pushed to the server, so an unbounded find() does not read the collection.
        limit: userLimit && userLimit > 0 ? Math.min(userLimit, cap) : cap,
        // Raw BSON numbers, so int, long and double stay distinguishable.
        promoteValues: false,
      });

      if (settings.explain) {
        const plan = await cursor.explain(settings.explain as never);
        return result(shapeSummary(lib, { explain: ejson(s, plan) }));
      }

      const docs = await drain(cursor, cap);
      const editable = docs.length > 0 && docs.every((d) => "_id" in d);
      return {
        ...documentResult(docs),
        ...(editable
          ? {
              editTarget: {
                table: `${s.database}.${name}`,
                // Canonical Extended JSON keeps the key's exact BSON type.
                rowKeys: docs.map((d) => lib.BSON.EJSON.stringify(d._id, { relaxed: false })),
                readOnlyColumns: ["_id"],
              },
            }
          : {}),
      };
    }

    case "aggregate": {
      const pipeline = pipelineOf(s, args[0]);
      const extra = optionsArg(1, ["allowDiskUse", "collation", "hint", "maxTimeMS", "comment", "let"]);
      const cursor = collection.aggregate(pipeline, { ...timed, ...extra, promoteValues: false });

      if (settings.explain) {
        const plan = await cursor.explain(settings.explain as never);
        return result(shapeSummary(lib, { explain: ejson(s, plan) }));
      }

      const docs = await drain(cursor, cap);
      if (docs.length === 0 && writesOutput(pipeline)) {
        return result(shapeSummary(lib, { acknowledged: true, wroteWith: lastStageName(pipeline) }), 0);
      }
      return documentResult(docs);
    }

    case "countDocuments":
    case "count": {
      const extra = optionsArg(1, ["limit", "skip", "hint", "maxTimeMS", "collation"]);
      const count = await collection.countDocuments(doc(0, "The filter"), { ...timed, ...extra });
      return result(shapeSummary(lib, { count }));
    }

    case "estimatedDocumentCount": {
      const count = await collection.estimatedDocumentCount(timed);
      return result(shapeSummary(lib, { count }));
    }

    case "distinct": {
      const field = args[0];
      if (!field || field.t !== "str") fail('distinct() expects a field name, e.g. distinct("status")');
      const values = await collection.distinct((field as { v: string }).v, doc(1, "The filter"), timed);
      return documentResult(values.slice(0, cap).map((value) => ({ value })));
    }

    case "getIndexes": {
      const indexes = await collection.listIndexes().toArray();
      return documentResult(indexes);
    }

    case "stats": {
      // A generic command takes its time limit inside the command document.
      const stats = await s.db.command({ collStats: name, ...timed });
      return documentResult([stats]);
    }

    case "insertOne": {
      if (!args[0]) fail("insertOne() expects a document");
      const res = await collection.insertOne(doc(0, "The document"));
      return result(shapeSummary(lib, { acknowledged: res.acknowledged, insertedId: res.insertedId }), 1);
    }

    case "insertMany": {
      const list = args[0];
      if (!list || list.t !== "arr") fail("insertMany() expects an array of documents");
      const docs = (list as { items: Value[] }).items.map((item) => materializeDocument(lib, item, "Each document"));
      if (docs.length === 0) fail("insertMany() needs at least one document");
      const res = await collection.insertMany(docs, optionsArg(1, ["ordered"]));
      return result(
        shapeSummary(lib, { acknowledged: res.acknowledged, insertedCount: res.insertedCount }),
        res.insertedCount
      );
    }

    case "updateOne":
    case "updateMany": {
      // An omitted filter would otherwise mean "every document".
      if (!args[0] || !args[1]) fail(`${method}() expects a filter and an update`);
      const filter = doc(0, "The filter");
      const update = args[1].t === "arr" ? pipelineOf(s, args[1]) : doc(1, "The update");
      const extra = optionsArg(2, ["upsert", "arrayFilters", "collation", "hint"]);
      const res =
        method === "updateOne"
          ? await collection.updateOne(filter, update, extra)
          : await collection.updateMany(filter, update, extra);
      return result(
        shapeSummary(lib, {
          acknowledged: res.acknowledged,
          matchedCount: res.matchedCount,
          modifiedCount: res.modifiedCount,
          upsertedCount: res.upsertedCount,
          upsertedId: res.upsertedId,
        }),
        res.modifiedCount + res.upsertedCount
      );
    }

    case "replaceOne": {
      if (!args[0] || !args[1]) fail("replaceOne() expects a filter and a replacement document");
      const res = await collection.replaceOne(
        doc(0, "The filter"),
        doc(1, "The replacement"),
        optionsArg(2, ["upsert", "collation", "hint"])
      );
      return result(
        shapeSummary(lib, {
          acknowledged: res.acknowledged,
          matchedCount: res.matchedCount,
          modifiedCount: res.modifiedCount,
          upsertedCount: res.upsertedCount,
          upsertedId: res.upsertedId,
        }),
        res.modifiedCount + res.upsertedCount
      );
    }

    case "deleteOne":
    case "deleteMany": {
      // `deleteMany()` with no argument is refused; `deleteMany({})` is explicit.
      if (!args[0]) fail(`${method}() expects a filter. Use ${method}({}) to match every document.`);
      const filter = doc(0, "The filter");
      const extra = optionsArg(1, ["collation", "hint"]);
      const res =
        method === "deleteOne"
          ? await collection.deleteOne(filter, extra)
          : await collection.deleteMany(filter, extra);
      return result(
        shapeSummary(lib, { acknowledged: res.acknowledged, deletedCount: res.deletedCount }),
        res.deletedCount
      );
    }

    case "createIndex": {
      if (!args[0]) fail("createIndex() expects the index keys, e.g. createIndex({ email: 1 })");
      const created = await collection.createIndex(
        doc(0, "The index keys") as never,
        args[1] ? doc(1, "createIndex() options") : {}
      );
      return result(shapeSummary(lib, { created }), 0);
    }

    case "dropIndex": {
      const target = args[0];
      if (!target) fail('dropIndex() expects an index name or its keys, e.g. dropIndex("email_1")');
      if (target.t === "str" && target.v === "*") fail("Dropping every index at once is not supported");
      const spec = target.t === "str" ? target.v : doc(0, "The index keys");
      await collection.dropIndex(spec as never);
      return result(shapeSummary(lib, { dropped: target.t === "str" ? target.v : ejson(s, spec) }), 0);
    }
  }

  return fail(`Unsupported method ${method}()`);
}

async function runDatabaseStatement(s: MongoPoolState, statement: Statement): Promise<NeutralResult> {
  const { method } = statement;
  if (statement.modifiers.some((m) => !NOOP_MODIFIERS.has(m.name))) {
    fail(`${method}() does not take chained calls`);
  }

  switch (method) {
    case "getCollectionNames": {
      const infos = await s.db.listCollections({}, { nameOnly: true }).toArray();
      const names = infos.map((c) => c.name).sort();
      return result(shapeDocuments(s.lib, names.map((name) => ({ name }))));
    }
    case "getCollectionInfos": {
      const infos = await s.db.listCollections().toArray();
      return result(shapeDocuments(s.lib, infos));
    }
    case "stats": {
      return result(shapeSummary(s.lib, await s.db.command({ dbStats: 1 })));
    }
  }

  return fail(
    `Unsupported method db.${method}(). Supported: ${Object.keys(DATABASE_METHODS)
      .map((m) => `db.${m}()`)
      .join(", ")}, or db.<collection>.<method>()`
  );
}

function runStatement(s: MongoPoolState, statement: Statement, options: RunOptions): Promise<NeutralResult> {
  if (options.readOnly) assertStatementReadOnly(statement);
  return statement.collection === null
    ? runDatabaseStatement(s, statement)
    : runCollectionStatement(s, statement, options);
}

/** Runs each statement in order and returns the last result. */
export async function runScript(s: MongoPoolState, text: string, options: RunOptions = {}): Promise<NeutralResult> {
  const { statements } = parseScript(text);
  if (statements.length === 0) fail("Enter a query, e.g. db.orders.find({})");
  if (options.readOnly && statements.length > 1) fail("Only a single statement is allowed.");

  let last: NeutralResult | undefined;
  for (const statement of statements) last = await runStatement(s, statement, options);
  return last as NeutralResult;
}

/** The server's plan for a single statement, as formatted JSON. */
export async function explainScript(s: MongoPoolState, text: string, mode: PlanMode): Promise<PlanResult> {
  if (mode === "off") return {};

  const { statements } = parseScript(text);
  if (statements.length !== 1) fail("Select a single statement to see its plan.");
  const statement = statements[0];
  if (statement.collection === null) return {};

  const lib = s.lib;
  const name = statement.collection;
  const { method, args } = statement;
  const collection = s.db.collection(name);
  const doc = (index: number, what: string) => materializeDocument(lib, args[index], what);
  let verbosity = mode === "actual" ? "executionStats" : "queryPlanner";

  let plan: unknown;
  switch (method) {
    case "find":
    case "findOne": {
      const settings = readModifiers(s, statement, method);
      const projection = settings.projection ?? (args[1] ? doc(1, "The projection") : undefined);
      plan = await collection
        .find(doc(0, "The filter"), {
          ...(projection ? { projection } : {}),
          ...(settings.sort ? { sort: settings.sort as never } : {}),
          ...(settings.skip ? { skip: settings.skip } : {}),
          ...(settings.limit ? { limit: settings.limit } : {}),
          ...(settings.hint !== undefined ? { hint: settings.hint as never } : {}),
        })
        .explain(verbosity as never);
      break;
    }
    case "aggregate": {
      const pipeline = pipelineOf(s, args[0]);
      // Never gather execution statistics for a pipeline that writes.
      if (writesOutput(pipeline)) verbosity = "queryPlanner";
      plan = await collection.aggregate(pipeline).explain(verbosity as never);
      break;
    }
    case "countDocuments":
    case "count":
      plan = await s.db.command({ explain: { count: name, query: doc(0, "The filter") }, verbosity });
      break;
    case "distinct": {
      const field = args[0];
      if (!field || field.t !== "str") return {};
      plan = await s.db.command({
        explain: { distinct: name, key: field.v, query: doc(1, "The filter") },
        verbosity,
      });
      break;
    }
    case "updateOne":
    case "updateMany": {
      if (!args[0] || !args[1]) return {};
      const u = args[1].t === "arr" ? pipelineOf(s, args[1]) : doc(1, "The update");
      plan = await s.db.command({
        explain: { update: name, updates: [{ q: doc(0, "The filter"), u, multi: method === "updateMany" }] },
        verbosity,
      });
      break;
    }
    case "deleteOne":
    case "deleteMany": {
      if (!args[0]) return {};
      plan = await s.db.command({
        explain: { delete: name, deletes: [{ q: doc(0, "The filter"), limit: method === "deleteOne" ? 1 : 0 }] },
        verbosity,
      });
      break;
    }
    default:
      return {};
  }

  return { planText: ejson(s, plan) };
}
