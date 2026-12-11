import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getCredentials, getOrCreatePool } from "@/lib/session-store";
import { getDriver } from "@/lib/db/registry";

/**
 * Databases on the server the current session is connected to, for the
 * header's database switcher. Listed through the live pool, so no credentials
 * are needed from the browser.
 */
export async function GET() {
  try {
    const session = await getSession();
    if (!session.connected || !session.sessionId || !getCredentials(session.sessionId)) {
      return NextResponse.json({ error: "Not connected" }, { status: 401 });
    }

    const current = session.databaseName ?? "";
    const driver = getDriver(getCredentials(session.sessionId)!.engine);

    let names: string[];
    let canList = true;
    try {
      const pool = await getOrCreatePool(session.sessionId);
      names = await driver.listDatabases(pool);
    } catch {
      // A restricted login may be able to use its database but not enumerate others.
      names = [];
      canList = false;
    }
    if (current && !names.includes(current)) names.unshift(current);

    return NextResponse.json({
      current,
      canList,
      databases: names.map((name) => ({ name, system: driver.isSystemDatabase(name) })),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
