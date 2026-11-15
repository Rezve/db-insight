import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "crypto";
import { listConnections, saveConnection, deleteConnection, SavedConnection, encryptPassword } from "@/lib/editor-db";
import {
  engineSchema,
  authModeSchema,
  CONNECTION_STRING_INVALID,
  SERVER_REQUIRED,
  hasServer,
  isConnectionStringValid,
  resolveServer,
} from "@/lib/connection-schema";

const saveConnectionSchema = z.object({
  name: z.string().min(1, "Connection name is required"),
  tag: z.string().optional(),
  color: z.string().optional(),
  engine: engineSchema,
  server: z.string().trim().default(""),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  auth_mode: authModeSchema,
  username: z.string().optional(),
  password: z.string().optional(),
  database_name: z.string().optional(),
  encrypt: z.boolean().default(false),
  trust_cert: z.boolean().default(false),
  connection_string: z.string().trim().max(4096).optional(),
  tls_ca: z.string().max(500_000).optional(),
})
  .refine((d) => hasServer({ server: d.server, connectionString: d.connection_string }), {
    message: SERVER_REQUIRED,
  })
  .refine((d) => isConnectionStringValid({ engine: d.engine, connectionString: d.connection_string }), {
    message: CONNECTION_STRING_INVALID,
  });

export async function GET() {
  try {
    const connections = listConnections();
    return NextResponse.json({ connections });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = saveConnectionSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const id = randomUUID();
    const passwordEnc = data.password && data.auth_mode === "sql" ? encryptPassword(data.password) : undefined;

    const conn: SavedConnection = {
      id,
      name: data.name,
      tag: data.tag,
      color: data.color,
      engine: data.engine,
      // Never the raw connection string: only its host list, without credentials.
      server: resolveServer({ server: data.server, connectionString: data.connection_string }),
      port: data.port,
      auth_mode: data.auth_mode,
      username: data.username,
      password_enc: passwordEnc,
      database_name: data.database_name,
      encrypt: data.encrypt ? 1 : 0,
      trust_cert: data.trust_cert ? 1 : 0,
      ask_to_save: 1,
      created_at: new Date().toISOString(),
      uri_enc: data.connection_string ? encryptPassword(data.connection_string) : null,
      tls_ca: data.tls_ca?.trim() ? data.tls_ca : null,
    };

    saveConnection(conn);

    return NextResponse.json({ success: true, id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "Connection ID required" }, { status: 400 });
    }

    deleteConnection(id);

    return NextResponse.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
