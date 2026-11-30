import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getSessionDriver, runIntrospection } from "@/lib/db";
import type { SearchConstraint, SearchIndex } from "@/types/db";

/**
 * Database-wide index and constraint names for the global search palette.
 * Each list fails independently: the palette still works without either.
 */
export async function GET() {
  try {
    const session = await getSession();
    if (!session.connected || !session.sessionId) {
      return NextResponse.json({ error: "Not connected" }, { status: 401 });
    }

    const { introspection } = getSessionDriver(session.sessionId);

    const [indexes, constraintRows] = await Promise.all([
      runIntrospection<SearchIndex>(session.sessionId, introspection.listIndexes()).catch(() => []),
      runIntrospection<SearchConstraint>(session.sessionId, introspection.listConstraints()).catch(
        () => []
      ),
    ]);

    // A primary key or unique constraint is usually backed by an index of the
    // same name (SQL Server, MySQL `PRIMARY`); list it once, as the index.
    const indexKeys = new Set(indexes.map((i) => `${i.schema}.${i.tableName}.${i.indexName}`));
    const constraints = constraintRows.filter(
      (c) =>
        !(
          (c.constraintType === "PRIMARY KEY" || c.constraintType === "UNIQUE") &&
          indexKeys.has(`${c.schema}.${c.tableName}.${c.constraintName}`)
        )
    );

    return NextResponse.json({ indexes, constraints });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
