import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/session";
import { getCredentials } from "@/lib/session-store";
import { establishSession } from "@/lib/establish-session";

const schema = z.object({
  database: z.string().trim().min(1, "Database name is required").max(256),
});

/**
 * Moves the current session to another database on the same server, reusing
 * the in-memory credentials. The old pool is closed only once the new one is up.
 */
export async function POST(req: NextRequest) {
  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    const session = await getSession();
    const credentials = session.sessionId ? getCredentials(session.sessionId) : undefined;
    if (!session.connected || !credentials || !session.serverName) {
      return NextResponse.json(
        { success: false, error: "Session expired, please reconnect" },
        { status: 401 }
      );
    }

    const { database } = parsed.data;
    if (database === session.databaseName) {
      return NextResponse.json({ success: true, databaseName: database, serverName: session.serverName });
    }

    try {
      await establishSession({
        engine: credentials.engine,
        input: credentials.input,
        database,
        server: session.serverName,
        connectionId: session.connectionId,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Connection failed";
      return NextResponse.json({ success: false, error: message }, { status: 400 });
    }

    return NextResponse.json({ success: true, databaseName: database, serverName: session.serverName });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
