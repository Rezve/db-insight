import type { Document } from "mongodb";
import type { NativeOp } from "../../types";
import { describeTypes, frequencyOf, inferSchema, type InferredSchema } from "./infer";
import { toDisplayString } from "./normalize";
import { cached, META_TIMEOUT_MS, type MongoPoolState } from "./state";

/**
 * Executes the native operations issued by `queries.ts`.
 *
 * Each operation returns rows with exactly the column names the SQL engines
 * return for the same introspection builder, so nothing downstream knows it is
 * talking to MongoDB.
 */

type Row = Record<string, unknown>;

const GB = 1024 ** 3;
const timed = { maxTimeMS: META_TIMEOUT_MS };

/** Documents read to infer one collection's fields on its own page. */
const SAMPLE_ONE = 1000;
/** Documents read per collection when listing fields for every collection. */
const SAMPLE_ALL = 200;
/** Collections inspected by whole-database operations before giving up on the rest. */
const MAX_COLLECTIONS = 200;
const CONCURRENCY = 6;

const toGB = (bytes: unknown) => Number((Number(bytes ?? 0) / GB).toFixed(9));
const num = (value: unknown) => (value == null ? 0 : Number(value));

function collectionArg(args: NativeOp["args"]): string {
  const name = args?.collection;
  if (typeof name !== "string" || !name) throw new Error("Collection name is required");
  return name;
}

/** Runs `task` over `items` a few at a time, keeping results in order. */
async function mapLimit<T, R>(items: T[], task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  return results;
}

interface CollectionEntry {
  name: string;
  isView: boolean;
}

function listCollections(s: MongoPoolState): Promise<CollectionEntry[]> {
  return cached(s, "collections", 5_000, async () => {
    const infos = await s.db.listCollections({}, { nameOnly: true }).toArray();
    return infos
      .filter((c) => !c.name.startsWith("system."))
      .map((c) => ({ name: c.name, isView: c.type === "view" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}

const baseCollections = async (s: MongoPoolState) =>
  (await listCollections(s)).filter((c) => !c.isView).slice(0, MAX_COLLECTIONS);

/**
 * A view has no storage and no indexes of its own, and the server rejects
 * `listIndexes` and `$collStats` on one outright. Those operations answer with
 * no rows instead, as the SQL engines do for a view.
 */
const isView = async (s: MongoPoolState, name: string) =>
  (await listCollections(s)).some((c) => c.name === name && c.isView);

interface StorageStats {
  storageSize: number;
  totalIndexSize: number;
  indexSizes: Record<string, number>;
}

/**
 * Collection storage figures. MongoDB prefers the `$collStats` stage (the
 * command is deprecated there); DocumentDB is asked through the command, which
 * is the form its documentation describes. Either falls back to the other.
 */
function storageStats(s: MongoPoolState, name: string): Promise<StorageStats> {
  return cached(s, `collStats:${name}`, 10_000, async () => {
    const viaStage = async (): Promise<Document[]> => {
      const docs = await s.db
        .collection(name)
        .aggregate([{ $collStats: { storageStats: {} } }], timed)
        .toArray();
      return docs.map((d) => d.storageStats ?? {});
    };
    const viaCommand = async (): Promise<Document[]> => [await s.db.command({ collStats: name, ...timed })];

    const [first, second] = s.flavor === "documentdb" ? [viaCommand, viaStage] : [viaStage, viaCommand];
    let parts: Document[];
    try {
      parts = await first();
    } catch {
      parts = await second();
    }

    // A sharded collection reports one document per shard.
    const total: StorageStats = { storageSize: 0, totalIndexSize: 0, indexSizes: {} };
    for (const part of parts) {
      total.storageSize += num(part.storageSize);
      total.totalIndexSize += num(part.totalIndexSize);
      for (const [index, size] of Object.entries(part.indexSizes ?? {})) {
        total.indexSizes[index] = (total.indexSizes[index] ?? 0) + num(size);
      }
    }
    return total;
  });
}

/**
 * MongoDB indexes have names but no numeric ids. Ranking by name with `_id_`
 * first gives a stable id that the index list, sizes and usage all agree on.
 */
function rankIndexes(names: string[]): Map<string, number> {
  const ordered = [...new Set(names)].sort((a, b) => {
    if (a === "_id_") return -1;
    if (b === "_id_") return 1;
    return a.localeCompare(b);
  });
  return new Map(ordered.map((name, i) => [name, i + 1]));
}

function indexType(index: Document): string {
  const values = Object.values(index.key ?? {});
  const keys = Object.keys(index.key ?? {});
  let type = "BTREE";
  if (values.includes("text")) type = "TEXT";
  else if (values.includes("2dsphere")) type = "2DSPHERE";
  else if (values.includes("2d")) type = "2D";
  else if (values.includes("hashed")) type = "HASHED";
  else if (keys.some((k) => k.includes("$**"))) type = "WILDCARD";

  if (index.expireAfterSeconds != null) type += ` · TTL ${index.expireAfterSeconds}s`;
  if (index.sparse) type += " · SPARSE";
  return type;
}

/** Field names an index covers. Text indexes keep theirs under `weights`. */
function indexFields(index: Document): string[] {
  const keys = Object.keys(index.key ?? {});
  if (keys.includes("_fts") && index.weights) return Object.keys(index.weights);
  return keys;
}

async function indexUsageByName(s: MongoPoolState, name: string): Promise<Map<string, number>> {
  const stats = await s.db.collection(name).aggregate([{ $indexStats: {} }], timed).toArray();
  const ops = new Map<string, number>();
  // One document per index per node; a replica set member only reports itself.
  for (const stat of stats) ops.set(stat.name, (ops.get(stat.name) ?? 0) + num(stat.accesses?.ops));
  return ops;
}

function sampleSchema(s: MongoPoolState, name: string, size: number): Promise<InferredSchema> {
  return cached(s, `schema:${size}:${name}`, 60_000, async () => {
    const collection = s.db.collection(name);
    // Raw BSON types, so an int is not confused with a double.
    const options = { ...timed, promoteValues: false };
    let docs: Document[];
    try {
      docs = await collection.aggregate([{ $sample: { size } }], options).toArray();
    } catch {
      // `$sample` is not available everywhere; the first documents are a fair fallback.
      docs = await collection.find({}, { ...options, limit: size }).toArray();
    }
    return inferSchema(docs);
  });
}

/** The first `limit` documents of a collection, or all of them when `limit` is 0. */
const samplePrefix = (limit: unknown): Document[] => (num(limit) > 0 ? [{ $limit: num(limit) }] : []);

function fieldArg(args: NativeOp["args"]): string {
  const field = args?.field;
  if (typeof field !== "string" || !field) throw new Error("Field name is required");
  return field;
}

async function dbStats(s: MongoPoolState): Promise<Document> {
  return cached(s, "dbStats", 5_000, () => s.db.command({ dbStats: 1, ...timed }));
}

async function serverStatus(s: MongoPoolState): Promise<Document> {
  return cached(s, "serverStatus", 5_000, () => s.db.command({ serverStatus: 1, ...timed }));
}

function startTimeOf(status: Document): Date | null {
  const uptimeSeconds = num(status.uptime);
  if (!uptimeSeconds) return null;
  const now = status.localTime instanceof Date ? status.localTime.getTime() : Date.now();
  return new Date(now - uptimeSeconds * 1000);
}

export async function runNative(s: MongoPoolState, native: NativeOp): Promise<Row[]> {
  const { op, args } = native;

  switch (op) {
    // Stored procedures, triggers, foreign keys, the missing-index advisor.
    case "empty":
      return [];

    case "listTables": {
      const collections = await listCollections(s);
      return collections.map((c) => ({
        schema: s.database,
        name: c.name,
        type: c.isView ? "VIEW" : "BASE TABLE",
      }));
    }

    case "viewDefinition": {
      const name = collectionArg(args);
      const [info] = await s.db.listCollections({ name }).toArray();
      const options = (info as { options?: Document } | undefined)?.options;
      if (!options?.viewOn) return [];
      const pipeline = s.lib.BSON.EJSON.stringify(options.pipeline ?? [], undefined, 2, { relaxed: true });
      return [
        {
          definition:
            `// View on collection "${options.viewOn}"\n` +
            `db.createView(\n  ${JSON.stringify(name)},\n  ${JSON.stringify(options.viewOn)},\n` +
            `${pipeline.replace(/^/gm, "  ")}\n)`,
        },
      ];
    }

    case "rowCountFast": {
      const rowCount = await s.db.collection(collectionArg(args)).estimatedDocumentCount(timed);
      return [{ rowCount }];
    }

    case "rowCountExact": {
      const rowCount = await s.db.collection(collectionArg(args)).countDocuments({}, { maxTimeMS: 120_000 });
      return [{ rowCount }];
    }

    case "listIndexes":
      return cached(s, "allIndexes", 30_000, async () => {
        const collections = await baseCollections(s);
        const lists = await mapLimit(collections, (c) =>
          s.db.collection(c.name).listIndexes().toArray().catch((): Document[] => []),
        );
        return collections.flatMap((c, i) =>
          lists[i].map((index) => ({ schema: s.database, tableName: c.name, indexName: index.name })),
        );
      });

    case "indexInfo": {
      if (await isView(s, collectionArg(args))) return [];
      const indexes = await s.db.collection(collectionArg(args)).listIndexes().toArray();
      const ids = rankIndexes(indexes.map((i) => i.name));
      const rows: Row[] = [];
      for (const index of [...indexes].sort((a, b) => ids.get(a.name)! - ids.get(b.name)!)) {
        const isId = index.name === "_id_";
        indexFields(index).forEach((field, position) => {
          rows.push({
            indexName: index.name,
            indexId: ids.get(index.name),
            type: indexType(index),
            isUnique: isId || Boolean(index.unique),
            isPrimaryKey: isId,
            // A hidden index is kept up to date but ignored by the planner.
            isDisabled: Boolean(index.hidden),
            filterDefinition: index.partialFilterExpression
              ? s.lib.BSON.EJSON.stringify(index.partialFilterExpression, { relaxed: true })
              : null,
            columnName: field,
            isIncluded: false,
            keyOrdinal: position + 1,
          });
        });
      }
      return rows;
    }

    case "indexSizes": {
      if (await isView(s, collectionArg(args))) return [];
      const stats = await storageStats(s, collectionArg(args));
      const ids = rankIndexes(Object.keys(stats.indexSizes));
      return Object.entries(stats.indexSizes).map(([name, bytes]) => ({
        indexId: ids.get(name),
        sizeGB: toGB(bytes),
      }));
    }

    case "indexUsage": {
      const name = collectionArg(args);
      if (await isView(s, name)) return [];
      const [ops, stats] = await Promise.all([
        indexUsageByName(s, name),
        storageStats(s, name).catch(() => null),
      ]);
      const ids = rankIndexes([...ops.keys()]);
      return [...ops.entries()]
        .sort((a, b) => ids.get(a[0])! - ids.get(b[0])!)
        .map(([indexName, count]) => ({
          indexName,
          indexId: ids.get(indexName),
          // MongoDB counts operations that used the index, without separating
          // seeks from scans; they are reported as scans, as for MySQL.
          userSeeks: 0,
          userScans: count,
          userLookups: 0,
          userUpdates: 0,
          lastUserSeek: null,
          lastUserScan: null,
          lastUserLookup: null,
          sizeGB: stats?.indexSizes[indexName] != null ? toGB(stats.indexSizes[indexName]) : null,
        }));
    }

    case "tableSizes": {
      const collections = await baseCollections(s);
      const sizes = await mapLimit(collections, (c) => storageStats(s, c.name).catch(() => null));
      return collections.map((c, i) => ({
        schema: s.database,
        name: c.name,
        sizeGB: sizes[i] ? toGB(sizes[i]!.storageSize + sizes[i]!.totalIndexSize) : null,
      }));
    }

    case "tableSize": {
      if (await isView(s, collectionArg(args))) return [];
      const stats = await storageStats(s, collectionArg(args));
      return [{ sizeGB: toGB(stats.storageSize + stats.totalIndexSize) }];
    }

    case "tableColumns": {
      const schema = await sampleSchema(s, collectionArg(args), SAMPLE_ONE);
      return schema.fields.map((field, i) => ({
        ordinal: i + 1,
        columnName: field.path,
        dataType: describeTypes(field),
        maxLength: null,
        numericPrecision: null,
        numericScale: null,
        isNullable: field.sawNull || field.count < schema.sampleSize ? "YES" : "NO",
        columnDefault: null,
        isIdentity: false,
        isPrimaryKey: field.path === "_id",
        fkSchema: null,
        fkTable: null,
        fkColumn: null,
        frequency: frequencyOf(field, schema.sampleSize),
        sampleSize: schema.sampleSize,
      }));
    }

    case "schemaColumns": {
      const only = typeof args?.collection === "string" ? args.collection : null;
      const names = only
        ? [only]
        : (await listCollections(s)).slice(0, MAX_COLLECTIONS).map((c) => c.name);
      const size = only ? SAMPLE_ONE : SAMPLE_ALL;
      // One unreadable collection should not hide the fields of all the others.
      const schemas = await mapLimit(names, (name) => sampleSchema(s, name, size).catch(() => null));
      const rows: Row[] = [];
      schemas.forEach((schema, i) => {
        for (const field of schema?.fields ?? []) {
          rows.push({
            tableSchema: s.database,
            tableName: names[i],
            columnName: field.path,
            dataType: describeTypes(field),
            isNullable: field.sawNull || field.count < schema!.sampleSize ? "YES" : "NO",
            maxLength: null,
          });
        }
      });
      return rows;
    }

    case "serverStartTime": {
      const started = startTimeOf(await serverStatus(s));
      return started ? [{ serverStartTime: started }] : [];
    }

    case "summaryObjectCounts": {
      const collections = await listCollections(s);
      const tableCount = collections.filter((c) => !c.isView).length;
      return [
        {
          tableCount,
          viewCount: collections.length - tableCount,
          procedureCount: 0,
          functionCount: 0,
          totalColumnCount: 0,
          // Every collection has the mandatory `_id` key.
          tablesWithPK: tableCount,
          foreignKeyCount: 0,
        },
      ];
    }

    case "summaryStorage": {
      const [stats, collections] = await Promise.all([dbStats(s), baseCollections(s)]);
      const sizes = await mapLimit(collections, (c) => storageStats(s, c.name).catch(() => null));
      let largest: string | null = null;
      let largestBytes = -1;
      sizes.forEach((size, i) => {
        const bytes = size ? size.storageSize + size.totalIndexSize : -1;
        if (bytes > largestBytes) {
          largestBytes = bytes;
          largest = collections[i].name;
        }
      });
      return [
        {
          totalSizeGB: toGB(num(stats.storageSize) + num(stats.indexSize)),
          dataSizeGB: toGB(stats.storageSize),
          indexSizeGB: toGB(stats.indexSize),
          largestTableName: largest ? `${s.database}.${largest}` : null,
        },
      ];
    }

    case "summaryRowCount":
      return [{ totalRows: num((await dbStats(s)).objects) }];

    case "summaryIndexHealth":
      return [
        {
          totalIndexes: num((await dbStats(s)).indexes),
          disabledIndexes: 0,
          tablesWithMissingIndexes: 0,
          missingIndexCount: 0,
        },
      ];

    case "summaryIndexUsage": {
      const collections = await baseCollections(s);
      const usage = await mapLimit(collections, (c) => indexUsageByName(s, c.name).catch(() => null));
      let totalScans = 0;
      let unusedIndexCount = 0;
      for (const ops of usage) {
        if (!ops) continue;
        for (const [name, count] of ops) {
          totalScans += count;
          if (count === 0 && name !== "_id_") unusedIndexCount++;
        }
      }
      return [{ totalSeeks: 0, totalScans, totalLookups: 0, totalUpdates: 0, unusedIndexCount }];
    }

    case "summaryServerInfo": {
      const build = await cached(s, "buildInfo", 60_000, () => s.db.command({ buildInfo: 1 }));
      // serverStatus needs a monitoring role; the version is still worth showing without it.
      const status = await serverStatus(s).catch(() => null);
      const started = status ? startTimeOf(status) : null;
      const enterprise = Array.isArray(build.modules) && build.modules.includes("enterprise");
      return [
        {
          // No serverName: the routes then fall back to the host the user
          // connected to. A replica set would otherwise report whichever member
          // answered, and history snapshots would be filed under shifting names.
          databaseName: s.database,
          sqlVersion: String(build.version ?? ""),
          edition:
            s.flavor === "documentdb"
              ? "Amazon DocumentDB"
              : enterprise
                ? "MongoDB Enterprise"
                : "MongoDB",
          serverStartTime: started ?? "",
          uptimeMinutes: status ? Math.floor(num(status.uptime) / 60) : 0,
        },
      ];
    }

    case "distRowCount": {
      const collection = s.db.collection(collectionArg(args));
      const limit = num(args?.limit);
      if (limit <= 0) return [{ cnt: await collection.countDocuments({}, { maxTimeMS: 120_000 }) }];
      const [row] = await collection
        .aggregate([{ $limit: limit }, { $count: "cnt" }], timed)
        .toArray();
      return [{ cnt: num(row?.cnt) }];
    }

    case "distBaseStats": {
      const collection = s.db.collection(collectionArg(args));
      const field = fieldArg(args);
      const ref = `$${field}`;
      const prefix = samplePrefix(args?.limit);
      const heavy = { maxTimeMS: 120_000, allowDiskUse: true };

      // Two grouping steps rather than `$addToSet`, which would build one
      // array of every distinct value and can exceed the document size limit.
      const [counts] = await collection
        .aggregate(
          [
            ...prefix,
            { $group: { _id: ref, c: { $sum: 1 } } },
            {
              $group: {
                _id: null,
                totalRows: { $sum: "$c" },
                groups: { $sum: 1 },
                nullCount: { $sum: { $cond: [{ $eq: ["$_id", null] }, "$c", 0] } },
              },
            },
          ],
          heavy
        )
        .toArray();

      const totalRows = num(counts?.totalRows);
      const nullCount = num(counts?.nullCount);
      const row: Row = {
        totalRows,
        nonNullCount: totalRows - nullCount,
        nullCount,
        // Missing and null fields share one group, which is not a distinct value.
        distinctCount: Math.max(0, num(counts?.groups) - (nullCount > 0 ? 1 : 0)),
      };

      if (args?.isNumeric) {
        const group = (withStdDev: boolean): Document => ({
          $group: {
            _id: null,
            minValue: { $min: ref },
            maxValue: { $max: ref },
            avgValue: { $avg: ref },
            ...(withStdDev ? { stddev: { $stdDevSamp: ref } } : {}),
          },
        });
        const numeric = (withStdDev: boolean) =>
          collection
            .aggregate([...prefix, { $match: { [field]: { $type: "number" } } }, group(withStdDev)], heavy)
            .toArray();
        let stats: Document | undefined;
        try {
          [stats] = await numeric(true);
        } catch {
          // Engines without `$stdDevSamp` still report min / max / average.
          [stats] = await numeric(false);
        }
        if (stats) {
          const scalar = (v: unknown) => (v == null ? undefined : Number(String(v)));
          row.minValue = scalar(stats.minValue);
          row.maxValue = scalar(stats.maxValue);
          row.avgValue = scalar(stats.avgValue);
          row.stddev = scalar(stats.stddev);
        }
      }
      return [row];
    }

    case "distTopValues": {
      const collection = s.db.collection(collectionArg(args));
      const field = fieldArg(args);
      const totalRows = num(args?.totalRows);
      const groups = await collection
        .aggregate(
          [
            ...samplePrefix(args?.limit),
            { $match: { [field]: { $ne: null } } },
            { $group: { _id: `$${field}`, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: num(args?.topLimit) || 20 },
          ],
          { maxTimeMS: 120_000, allowDiskUse: true }
        )
        .toArray();
      return groups.map((g) => {
        const value = toDisplayString(s.lib, g._id);
        return {
          value: value.length > 500 ? `${value.slice(0, 500)}…` : value,
          count: num(g.count),
          percentage: totalRows > 0 ? Math.round((num(g.count) * 10000) / totalRows) / 100 : 0,
        };
      });
    }
  }

  throw new Error(`Unknown MongoDB operation "${op}"`);
}
