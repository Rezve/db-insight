import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getDriver } from "@/lib/db/registry";
import { getConnection } from "@/lib/editor-db";

export async function GET() {
  const session = await getSession();
  const engine = session.engine ?? "sqlserver";

  // The UI uses these to hide panels the engine cannot serve.
  const driver = getDriver(engine);
  // The saved connection in use, if any, so the header can show its name and color.
  const saved = session.connectionId ? getConnection(session.connectionId) : undefined;

  return NextResponse.json({
    serverName: session.serverName ?? "",
    databaseName: session.databaseName ?? "",
    engine,
    engineLabel: driver.label,
    defaultSchema: driver.defaultSchema,
    formatterDialect: driver.formatterDialect,
    capabilities: driver.capabilities,
    connectionId: saved?.id ?? null,
    connectionName: saved?.name ?? null,
    connectionColor: saved?.color ?? null,
  });
}
