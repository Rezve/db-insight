import { randomUUID } from "crypto";
import { getSession } from "@/lib/session";
import { setCredentials, getOrCreatePool, clearSession } from "@/lib/session-store";
import { getDriver } from "@/lib/db/registry";
import type { ConnectInput, DbEngine } from "@/lib/db/types";
import { mcpScopeKey } from "@/lib/scope-key";
import { getMcpPrefs } from "@/lib/editor-db";
import { enableMcp } from "@/lib/mcp/state";

export interface EstablishSessionArgs {
  engine: DbEngine;
  input: ConnectInput;
  database: string;
  /** Display / scope name for the server, as stored on the session cookie. */
  server: string;
  /** Set when connecting through a saved connection. */
  connectionId?: string;
}

/**
 * Opens a pool for `database` under a fresh runtime session and points the
 * session cookie at it. Used by the initial connect and by in-dashboard
 * switching alike.
 *
 * The previous session (if any) is torn down only once the new pool is up, so
 * a failed switch leaves the user where they were. Throws on connect failure.
 */
export async function establishSession({
  engine,
  input,
  database,
  server,
  connectionId,
}: EstablishSessionArgs): Promise<{ sessionId: string }> {
  const driver = getDriver(engine);
  const config = driver.buildConfig(input, database);
  const sessionId = randomUUID();

  setCredentials(sessionId, { engine, config, input });

  try {
    await getOrCreatePool(sessionId);
  } catch (err) {
    await clearSession(sessionId);
    throw err;
  }

  const session = await getSession();
  const previousSessionId = session.sessionId;

  session.sessionId = sessionId;
  session.connectionId = connectionId;
  session.connected = true;
  session.engine = engine;
  session.databaseName = database;
  session.serverName = server;
  await session.save();

  // Release the old pool and its MCP access; it is no longer reachable.
  if (previousSessionId && previousSessionId !== sessionId) {
    await clearSession(previousSessionId);
  }

  // Restore MCP if it was left on the last time this database was used.
  const mcpServer = mcpScopeKey(engine, server);
  const mcpPrefs = getMcpPrefs(mcpServer, database);
  if (mcpPrefs?.enabled) {
    enableMcp(sessionId, {
      serverName: mcpServer,
      databaseName: database,
      requireApproval: mcpPrefs.requireApproval,
    });
  }

  return { sessionId };
}
