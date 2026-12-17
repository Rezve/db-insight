import type { SampleSize, TableColumnDetail, ExtendedColumnDetail, IndexInfo } from "@/types/analysis";

export type DbEngine = "sqlserver" | "postgres" | "mysql" | "mongodb" | "documentdb";

export const DB_ENGINES: DbEngine[] = ["sqlserver", "postgres", "mysql", "mongodb", "documentdb"];

export function isDbEngine(value: unknown): value is DbEngine {
  return typeof value === "string" && (DB_ENGINES as string[]).includes(value);
}

export type AuthMode = "sql" | "windows";

export interface ConnectInput {
  engine: DbEngine;
  authMode: AuthMode;
  /** "host", "host\INSTANCE" or "host,port" (SQL Server); plain host elsewhere. */
  server: string;
  port?: number;
  username?: string;
  password?: string;
  encrypt: boolean;
  trustServerCertificate: boolean;
  /**
   * A full `mongodb://` or `mongodb+srv://` URI (MongoDB engines only). It
   * supplies hosts and options; non-empty `username` / `password` fields
   * override any credentials inside it.
   */
  connectionString?: string;
  /** PEM text of a CA certificate to trust, e.g. the Amazon RDS CA bundle. */
  tlsCA?: string;
}

/* ------------------------------------------------------------------ *
 * Parameters and results
 * ------------------------------------------------------------------ */

/**
 * Engine-neutral parameter type. Drivers map these onto their own type systems;
 * omitting it lets the driver infer from the JS value.
 */
export type NeutralType = "string" | "number" | "boolean" | "datetime" | "binary" | "json";

export interface QueryParam {
  value: unknown;
  type?: NeutralType;
  /**
   * Declared length for string parameters. Identifiers bind as 128 (SQL Server
   * `sysname`); omit for unbounded values.
   */
  maxLength?: number;
}

export type QueryParams = Record<string, QueryParam>;

/**
 * An operation a non-SQL driver runs through its own client API instead of as
 * query text. `op` names the operation; the driver that issued it interprets it.
 */
export interface NativeOp {
  op: string;
  args?: Record<string, unknown>;
}

/** A query plus its bound parameters, as produced by the introspection builders. */
export interface PreparedQuery {
  /** Query text. Empty when `native` carries the operation instead. */
  sql: string;
  params?: QueryParams;
  /**
   * Set by engines with no SQL (MongoDB). When present, the query is executed
   * through `DbDriver.runNative` and must return rows with the same column
   * names the SQL engines produce for the same builder.
   */
  native?: NativeOp;
}

export interface QueryOptions {
  /** Upper bound on rows fetched from the server, where the driver can push it down. */
  maxRows?: number;
  timeoutMs?: number;
}

/** A batch of data-grid cell edits, addressed by the row keys in `EditTarget`. */
export interface GridEditRequest {
  table: string;
  updates: { key: string; set: Record<string, string | null> }[];
}

export interface GridEditResult {
  /** Rows the edits matched. */
  matched: number;
  /** Per update, the stored values after type conversion, as canonical Extended JSON. */
  saved: Record<string, unknown>[];
}

/**
 * Tells the data grid that a result's rows map one-to-one onto rows of `table`
 * and can be edited in place. `rowKeys[i]` identifies `rows[i]`.
 */
export interface EditTarget {
  table: string;
  rowKeys: string[];
  /** Columns that must not be edited (the row key itself). */
  readOnlyColumns: string[];
}

export interface ResultColumn {
  name: string;
  dataType: string;
}

export interface NeutralResult {
  columns: ResultColumn[];
  rows: Record<string, unknown>[];
  rowsAffected: number[];
  /** Driver info/notice messages (mssql `info` events, pg notices). */
  messages: string[];
  /**
   * All result sets, when the engine returns more than one. Only SQL Server
   * currently produces these (actual-execution-plan batches rely on it).
   */
  recordsets?: Record<string, unknown>[][];
  /** Present when the driver can edit this result's rows in place (MongoDB `find`). */
  editTarget?: EditTarget;
  /**
   * The unflattened documents behind `rows`, one per row, as canonical Extended
   * JSON. Null marks a document too large to send. Document databases only.
   */
  documents?: (Record<string, unknown> | null)[];
}

/** Opaque connection pool wrapper. `raw` is the driver's own pool object. */
export interface PoolHandle {
  engine: DbEngine;
  raw: unknown;
}

export type PlanMode = "off" | "actual" | "estimated";

export interface PlanResult {
  /** SQL Server ShowPlan XML, when the engine produces it. */
  planXml?: string;
  /** EXPLAIN output rendered as text, for engines without a structured plan model. */
  planText?: string;
}

/* ------------------------------------------------------------------ *
 * Capabilities
 * ------------------------------------------------------------------ */

/**
 * What an engine can actually do. The UI hides or disables anything a driver
 * does not declare, rather than failing at query time.
 */
export interface DriverCapabilities {
  /** A real namespace tier above tables (SQL Server `dbo`, Postgres `public`). */
  schemas: boolean;
  storedProcedures: boolean;
  functions: boolean;
  identityColumns: boolean;
  computedColumns: boolean;
  columnComments: boolean;
  tableSizes: boolean;
  indexUsageStats: boolean;
  /** Engine-provided index recommendations (SQL Server missing-index DMVs). */
  missingIndexAdvisor: boolean;
  /** Indexes can be disabled/rebuilt/reorganized in place. */
  indexDisableRebuild: boolean;
  /** Index definitions support non-key INCLUDE columns. */
  includeColumns: boolean;
  /** Partial/filtered indexes. */
  filteredIndexes: boolean;
  serverUptime: boolean;
  /** `SET STATISTICS IO/TIME`-style per-query server messages. */
  sessionStatistics: boolean;
  windowsAuth: boolean;
  /** Connections are pinned to one database; switching requires a new pool. */
  databasePinnedToConnection: boolean;
  queryPlan: "showplan-xml" | "explain-json" | "explain-text" | false;

  /** What the query editor, data preview and MCP `run_query` speak. */
  queryLanguage: "sql" | "mongo-shell";
  views: boolean;
  triggers: boolean;
  foreignKeys: boolean;
  /** Columns have a declared definition that can be altered (type, default, rename). */
  columnDdl: boolean;
  /** Existing indexes can be dropped from the table page. */
  indexManagement: boolean;
  /**
   * The index dialog offers disable / rebuild / reorganize. Separate from
   * `indexDisableRebuild`, which only says whether *disabling* is real: Postgres
   * and MySQL cannot disable an index but do support rebuild.
   */
  indexMaintenance: boolean;
  /** A `CREATE TABLE` script can be generated for a table. */
  ddlPreview: boolean;
  /** Column lists are inferred from sampled rows rather than declared. */
  inferredSchema: boolean;
  columnDistribution: boolean;
  /** Query-result cells can be edited in place. */
  inlineEdit: boolean;
}

/* ------------------------------------------------------------------ *
 * Introspection
 * ------------------------------------------------------------------ */

export interface IntrospectionQueries {
  listTables(): PreparedQuery;
  listStoredProcedures(): PreparedQuery;
  /**
   * Columns of every table. `only` is a hint for engines where listing columns
   * is expensive (MongoDB samples documents); SQL engines ignore it and callers
   * must still filter the rows.
   */
  schemaColumns(only?: { schema: string; table: string }): PreparedQuery;
  schemaRoutines(): PreparedQuery;
  schemaForeignKeys(): PreparedQuery;
  schemaParameters(): PreparedQuery;
  spDefinition(schema: string, name: string): PreparedQuery;
  viewDefinition(schema: string, name: string): PreparedQuery;
  /** DML triggers on tables and views, as `{ schema, tableName, name }` rows. */
  listTriggers(): PreparedQuery;
  triggerDetails(schema: string, table: string, name: string): PreparedQuery;

  rowCountFast(schema: string, table: string): PreparedQuery;
  rowCountExact(schema: string, table: string): PreparedQuery;

  /** One `{ schema, tableName, indexName }` row per named index in the database (global search). */
  listIndexes(): PreparedQuery;
  /**
   * One `{ schema, tableName, constraintName, constraintType, columnName }` row
   * per PK / UNIQUE / FK / CHECK constraint. `constraintType` uses the
   * INFORMATION_SCHEMA spelling (`PRIMARY KEY`, `FOREIGN KEY`, ...); `columnName`
   * is the first key column, or null when there is none (CHECK).
   */
  listConstraints(): PreparedQuery;

  indexInfo(schema: string, table: string): PreparedQuery;
  indexSizes(schema: string, table: string): PreparedQuery;
  indexUsage(schema: string, table: string): PreparedQuery;
  missingIndexes(schema: string, table: string): PreparedQuery;

  tableSizes(): PreparedQuery;
  tableSize(schema: string, table: string): PreparedQuery;

  tableColumns(schema: string, table: string): PreparedQuery;
  extendedColumnDetails(schema: string, table: string): PreparedQuery;
  fkDetails(schema: string, table: string): PreparedQuery;

  serverStartTime(): PreparedQuery;
  summaryObjectCounts(): PreparedQuery;
  summaryStorage(): PreparedQuery;
  summaryRowCount(): PreparedQuery;
  summaryIndexHealth(): PreparedQuery;
  summaryIndexUsage(): PreparedQuery;
  summaryServerInfo(): PreparedQuery;

  /** `SELECT ... FROM <table>` limited to `limit` rows, for the data grid. */
  previewQuery(schema: string, table: string, limit: number): string;

  /** Column-distribution analysis, which builds SQL per column. */
  distribution: DistributionQueries;
}

export interface DistributionQueries {
  /** Table expression to analyse — the whole table or a sampled subset. */
  sampleClause(schema: string, table: string, sampleSize: SampleSize): string;
  rowCount(sampleClause: string): string | PreparedQuery;
  baseStats(quotedColumn: string, sampleClause: string, isNumeric: boolean): string | PreparedQuery;
  topValues(
    quotedColumn: string,
    sampleClause: string,
    totalRows: number,
    limit: number
  ): string | PreparedQuery;
  isNumericType(dataType: string): boolean;
  isDateType(dataType: string): boolean;
}

/* ------------------------------------------------------------------ *
 * DDL
 * ------------------------------------------------------------------ */

export interface DdlBuilders {
  createTable(
    schema: string,
    table: string,
    columns: TableColumnDetail[],
    extended?: Map<string, ExtendedColumnDetail>
  ): string;
  indexes(schema: string, table: string, indexes: IndexInfo[]): string;
  missingIndex(
    equalityColumns: string | null,
    inequalityColumns: string | null,
    includedColumns: string | null,
    schema: string,
    table: string,
    idx: number
  ): string;
  alterColumn(
    schema: string,
    table: string,
    column: string,
    dataTypeFull: string,
    isNullable: boolean,
    collation?: string
  ): string;
  setDefault(
    schema: string,
    table: string,
    column: string,
    oldConstraintName: string | null,
    newDefault?: string
  ): string;
  columnComment(
    schema: string,
    table: string,
    column: string,
    comment: string,
    hasExisting: boolean
  ): string;
  dropIndex(schema: string, table: string, indexName: string): string;
  alterIndex(
    schema: string,
    table: string,
    indexName: string,
    action: "DISABLE" | "REBUILD" | "REORGANIZE",
    online?: boolean
  ): string;
  dropConstraint(schema: string, table: string, constraintName: string): string;
  renameColumn(schema: string, table: string, oldName: string, newName: string): string;

  /** Renders a column's full type, e.g. `nvarchar(100)` / `numeric(18, 4)`. */
  formatDataType(col: TableColumnDetail): string;
  /** Types for which a COLLATE clause is meaningful. */
  isCollatableType(dataType: string): boolean;
  /**
   * Statement prefixes `/api/schema/execute-ddl` will run. Each engine allows a
   * different verb set, so the allowlist travels with the driver.
   */
  allowedStatementPrefixes: string[];
  /**
   * Replaces the prefix check for engines whose statements are not SQL. Must be
   * pure: this object is also bundled for the browser.
   */
  isAllowedStatement?(statement: string): boolean;
}

/** Dialect names understood by `sql-formatter`. */
export type SqlDialect = "tsql" | "postgresql" | "mysql";

/* ------------------------------------------------------------------ *
 * Driver
 * ------------------------------------------------------------------ */

export interface DbDriver {
  engine: DbEngine;
  label: string;
  capabilities: DriverCapabilities;
  defaultPort: number;
  /** `dbo` / `public`; empty when the engine has no schema tier (MySQL). */
  defaultSchema: string;
  /** Database to connect to when enumerating databases. */
  bootstrapDatabase?: string;
  /** Dialect for `sql-formatter`; null when the engine's query language is not SQL. */
  formatterDialect: SqlDialect | null;

  buildConfig(input: ConnectInput, database: string): unknown;
  createPool(config: unknown): Promise<PoolHandle>;
  closePool(pool: PoolHandle): Promise<void>;
  isConnected(pool: PoolHandle): boolean;

  query(
    pool: PoolHandle,
    sql: string,
    params?: QueryParams,
    options?: QueryOptions
  ): Promise<NeutralResult>;
  /** Executes a `PreparedQuery.native` operation. Only non-SQL drivers implement it. */
  runNative?(pool: PoolHandle, native: NativeOp): Promise<Record<string, unknown>[]>;
  /** Applies data-grid edits natively, for engines where an `UPDATE` cannot be built. */
  applyGridEdits?(pool: PoolHandle, request: GridEditRequest): Promise<GridEditResult>;
  /**
   * Throws `ReadOnlyViolation`-style errors when `text` is not a single
   * read-only statement. Replaces the SQL guard for non-SQL engines.
   */
  assertReadOnly?(text: string): void;
  /**
   * Runs `sql` in a transaction that is always rolled back, with a statement
   * timeout, and read-only at the engine level where the engine supports it
   * (Postgres, MySQL). Used for untrusted callers such as the MCP server.
   */
  readOnlyQuery(
    pool: PoolHandle,
    sql: string,
    options: { timeoutMs: number; maxRows?: number }
  ): Promise<NeutralResult>;
  explain(pool: PoolHandle, sql: string, mode: PlanMode): Promise<PlanResult>;

  listDatabases(pool: PoolHandle): Promise<string[]>;
  isSystemDatabase(name: string): boolean;

  quoteId(name: string): string;

  introspection: IntrospectionQueries;
  ddl: DdlBuilders;
}
