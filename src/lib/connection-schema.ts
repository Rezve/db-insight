import { z } from "zod";
import { DB_ENGINES } from "@/lib/db/types";
import { getDriver } from "@/lib/db/registry";
import type { ConnectInput, DbEngine } from "@/lib/db/types";
import { engineDefaults } from "@/lib/engine-options";
import { parseMongoUri } from "@/lib/mongo-uri";

/**
 * One definition of a connection's shape, shared by `/api/connect`,
 * `/api/databases` and `/api/connections` so the three cannot drift apart.
 */
export const engineSchema = z.enum(DB_ENGINES as [DbEngine, ...DbEngine[]]);

export const authModeSchema = z.enum(["sql", "windows"]);

/** Largest CA bundle accepted; the Amazon RDS global bundle is about 170 KB. */
const MAX_CA_LENGTH = 500_000;

export const connectionFieldsSchema = z.object({
  engine: engineSchema,
  authMode: authModeSchema,
  // Empty is allowed here because a connection string can stand in for it;
  // `hasServer` enforces that one of the two is present.
  server: z.string().trim().default(""),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  encrypt: z.boolean().default(false),
  trustServerCertificate: z.boolean().default(true),
  connectionString: z.string().trim().max(4096).optional(),
  tlsCA: z.string().max(MAX_CA_LENGTH).optional(),
});

interface ConnectionShape {
  engine?: DbEngine;
  authMode?: string;
  server?: string;
  username?: string;
  password?: string;
  connectionString?: string;
}

export const SERVER_REQUIRED = "Server is required";
export const CREDENTIALS_REQUIRED = "Username and password are required";
export const CONNECTION_STRING_INVALID =
  "The connection string must start with mongodb:// or mongodb+srv://, and is only supported for MongoDB engines";

/** A server address, or a connection string that carries one. */
export function hasServer(input: ConnectionShape): boolean {
  return !!input.server?.trim() || !!input.connectionString?.trim();
}

/** A connection string is only accepted for engines that understand one. */
export function isConnectionStringValid(input: ConnectionShape): boolean {
  const uri = input.connectionString?.trim();
  if (!uri) return true;
  if (!input.engine || !engineDefaults(input.engine).supportsConnectionString) return false;
  return parseMongoUri(uri) !== null;
}

/**
 * Username and password are required for SQL authentication, except where a
 * connection string may carry them or the engine allows unauthenticated
 * access (a local MongoDB with access control off).
 */
export function hasRequiredCredentials(input: ConnectionShape): boolean {
  if (input.authMode !== "sql") return true;
  if (input.connectionString?.trim()) return true;
  if (input.engine && engineDefaults(input.engine).credentialsOptional) {
    // Both or neither: a password with no username cannot authenticate.
    return !input.password || !!input.username;
  }
  return !!input.username && !!input.password;
}

/**
 * The name a connection is known by: the server field, or the host list of
 * the connection string with its credentials removed. This is what gets stored
 * in the session, saved connections and per-connection local state.
 */
export function resolveServer(input: { server?: string; connectionString?: string }): string {
  const server = input.server?.trim();
  if (server) return server;
  const parsed = input.connectionString ? parseMongoUri(input.connectionString) : null;
  return parsed?.hosts ?? "";
}

/** Rejects an auth mode the engine cannot perform (e.g. Windows auth on MySQL). */
export function isAuthModeSupported(engine: DbEngine, authMode: string): boolean {
  if (authMode !== "windows") return true;
  return getDriver(engine).capabilities.windowsAuth;
}

export function toConnectInput(data: {
  engine: DbEngine;
  authMode: "sql" | "windows";
  server: string;
  port?: number;
  username?: string;
  password?: string;
  encrypt?: boolean;
  trustServerCertificate?: boolean;
  connectionString?: string;
  tlsCA?: string;
}): ConnectInput {
  return {
    engine: data.engine,
    authMode: data.authMode,
    server: resolveServer(data),
    port: data.port,
    username: data.username,
    password: data.password,
    encrypt: data.encrypt ?? false,
    trustServerCertificate: data.trustServerCertificate ?? true,
    ...(data.connectionString?.trim() ? { connectionString: data.connectionString.trim() } : {}),
    ...(data.tlsCA?.trim() ? { tlsCA: data.tlsCA } : {}),
  };
}
