import type { DbEngine } from "@/lib/db/types";

/**
 * Namespaces per-connection local state (editor tabs, closed tabs, history
 * snapshots) by engine as well as server.
 *
 * Those tables are keyed on `(server_name, database_name)`, which was
 * unambiguous while SQL Server was the only engine. It no longer is: a Postgres
 * and a MySQL server can both be `localhost` with a database of the same name.
 *
 * SQL Server keeps its bare server name so existing rows stay addressable —
 * this needs no migration, and `db_snapshots`' UNIQUE constraint (which SQLite
 * cannot alter in place) keeps working.
 */
export function scopeKey(engine: DbEngine | undefined, serverName: string): string {
  if (!engine || engine === "sqlserver") return serverName;
  return `${engine}:${serverName}`;
}

/** Engines whose MCP rows were written under the bare server name. */
const MCP_UNSCOPED: ReadonlySet<string> = new Set(["sqlserver", "postgres", "mysql"]);

/**
 * Server key for MCP preferences, tokens and the audit log.
 *
 * Those tables predate engine scoping and are keyed on the bare server name.
 * Engines added since are prefixed so a MongoDB database does not share a
 * token with a same-named database on the same host. The three original
 * engines keep the bare name: re-keying them would orphan their saved tokens
 * and force every MCP client to be reconfigured.
 */
export function mcpScopeKey(engine: DbEngine | undefined, serverName: string): string {
  if (!engine || MCP_UNSCOPED.has(engine)) return serverName;
  return `${engine}:${serverName}`;
}
