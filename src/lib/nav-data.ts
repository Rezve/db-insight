import { cache } from "react";
import { getSessionDriver, runIntrospection } from "@/lib/db";
import type { TableInfo, StoredProcedureInfo, TriggerInfo } from "@/types/db";

export interface NavData {
  tables: TableInfo[];
  storedProcedures: StoredProcedureInfo[];
  triggers: TriggerInfo[];
}

/**
 * Tables, views, procedures and triggers for the dashboard chrome. Wrapped in
 * React `cache()` so the sidebar and the header search share one round of
 * introspection per request. Never throws: failures yield empty lists.
 */
export const loadNavData = cache(async (sessionId: string): Promise<NavData> => {
  try {
    const { introspection, capabilities } = getSessionDriver(sessionId);
    const [tableRows, spRows, triggerRows] = await Promise.all([
      runIntrospection<{ schema: string; name: string; type: string }>(
        sessionId,
        introspection.listTables()
      ),
      // Sections the engine does not have are hidden, so do not query for them.
      capabilities.storedProcedures
        ? runIntrospection<{ schema: string; name: string }>(
            sessionId,
            introspection.listStoredProcedures()
          )
        : [],
      // Triggers are secondary; a failure here should not blank the rest of the sidebar.
      capabilities.triggers
        ? runIntrospection<TriggerInfo>(sessionId, introspection.listTriggers()).catch(() => [])
        : [],
    ]);

    return {
      tables: tableRows.map((row) => ({
        schema: row.schema,
        name: row.name,
        fullName: `${row.schema}.${row.name}`,
        type: row.type as "BASE TABLE" | "VIEW",
      })),
      storedProcedures: spRows.map((row) => ({
        schema: row.schema,
        name: row.name,
        fullName: `${row.schema}.${row.name}`,
      })),
      triggers: triggerRows.map((row) => ({
        schema: row.schema,
        tableName: row.tableName,
        name: row.name,
      })),
    };
  } catch {
    // Render an empty sidebar/search if DB queries fail.
    return { tables: [], storedProcedures: [], triggers: [] };
  }
});
