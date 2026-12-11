import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDriver } from "@/lib/db/registry";
import { isDbEngine, type DbEngine } from "@/lib/db/types";
import {
  engineSchema,
  authModeSchema,
  isAuthModeSupported,
  toConnectInput,
  CONNECTION_STRING_INVALID,
  hasRequiredCredentials,
  hasServer,
  isConnectionStringValid,
  resolveServer,
} from "@/lib/connection-schema";
import {
  getConnection,
  decryptPassword,
  findConnectionByCredentials,
} from "@/lib/editor-db";
import { establishSession } from "@/lib/establish-session";

const connectSchema = z.object({
  connectionId: z.string().uuid().optional(),
  engine: engineSchema.optional(),
  authMode: authModeSchema.optional(),
  server: z.string().trim().optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  database: z.string().min(1, "Database name is required").optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  encrypt: z.boolean().default(false).optional(),
  trustServerCertificate: z.boolean().default(true).optional(),
  connectionString: z.string().trim().max(4096).optional(),
  tlsCA: z.string().max(500_000).optional(),
}).refine(
  (d) => {
    if (d.connectionId) return true;
    if (!hasServer(d) || !d.database) return false;
    return hasRequiredCredentials(d);
  },
  { message: "Either connectionId or full connection details required" }
).refine((d) => !!d.connectionId || isConnectionStringValid(d), {
  message: CONNECTION_STRING_INVALID,
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = connectSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    let connectData = parsed.data;

    if (parsed.data.connectionId) {
      const saved = getConnection(parsed.data.connectionId);
      if (!saved) {
        return NextResponse.json(
          { success: false, error: "Connection not found" },
          { status: 404 }
        );
      }

      if (!isDbEngine(saved.engine)) {
        return NextResponse.json(
          { success: false, error: `Saved connection uses an unknown engine: ${saved.engine}` },
          { status: 400 }
        );
      }

      const decryptedPassword = saved.password_enc ? decryptPassword(saved.password_enc) : undefined;
      connectData = {
        connectionId: parsed.data.connectionId,
        engine: saved.engine,
        authMode: saved.auth_mode as "sql" | "windows",
        server: saved.server,
        port: saved.port,
        database: saved.database_name || "",
        username: saved.username,
        password: decryptedPassword,
        encrypt: saved.encrypt === 1,
        trustServerCertificate: saved.trust_cert === 1,
        // Stored encrypted: a connection string can embed a password.
        connectionString: saved.uri_enc ? decryptPassword(saved.uri_enc) : undefined,
        tlsCA: saved.tls_ca ?? undefined,
      };
    }

    // The server field, or the host list of the connection string.
    const server = resolveServer(connectData);

    if (!server || !connectData.authMode || !connectData.engine) {
      return NextResponse.json(
        { success: false, error: "Invalid connection data" },
        { status: 400 }
      );
    }

    const engine: DbEngine = connectData.engine;
    const driver = getDriver(engine);

    if (!isAuthModeSupported(engine, connectData.authMode)) {
      return NextResponse.json(
        { success: false, error: `${driver.label} does not support Windows authentication` },
        { status: 400 }
      );
    }

    const database = connectData.database || "";
    const input = toConnectInput({
      engine,
      authMode: connectData.authMode,
      server,
      port: connectData.port,
      username: connectData.username,
      password: connectData.password,
      encrypt: connectData.encrypt,
      trustServerCertificate: connectData.trustServerCertificate,
      connectionString: connectData.connectionString,
      tlsCA: connectData.tlsCA,
    });

    try {
      await establishSession({
        engine,
        input,
        database,
        server,
        connectionId: parsed.data.connectionId,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Connection failed";
      return NextResponse.json({ success: false, error: message }, { status: 400 });
    }

    // Check if we should prompt to save this connection
    // Don't prompt if using a saved connection OR if this exact connection already exists in the DB
    const existingConnection = findConnectionByCredentials(
      engine,
      server,
      connectData.port,
      connectData.username,
      connectData.database
    );
    const shouldPromptSave = !parsed.data.connectionId && !existingConnection;
    const savedConnectionForThisServer = parsed.data.connectionId ? getConnection(parsed.data.connectionId) : existingConnection;
    const askToSave = savedConnectionForThisServer?.ask_to_save ?? 1;

    return NextResponse.json({
      success: true,
      engine,
      databaseName: database,
      serverName: server,
      shouldPromptSave,
      askToSave: askToSave === 1,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
