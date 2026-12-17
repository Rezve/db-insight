import { assertReadOnlyShell } from "@/lib/mongo-shell/guard";
import { formatMongoUri, isAzureDocumentDb, parseMongoUri, redactMongoUri, type MongoUriParts } from "@/lib/mongo-uri";
import type { ConnectInput, DbDriver, DriverCapabilities, PoolHandle } from "../../types";
import { mongoDdl } from "./ddl";
import { applyGridEdits } from "./edit";
import { explainScript, runScript } from "./execute";
import { runNative } from "./introspect";
import { mongoIntrospection, quoteId } from "./queries";
import { loadMongo, state, type MongoFlavor, type MongoPoolState } from "./state";

const SYSTEM_DATABASES = new Set(["admin", "local", "config"]);

/** What `createPool` needs. Credentials travel in `options`, never in `uri`. */
interface MongoConfig {
  uri: string;
  options: Record<string, unknown>;
  database: string;
  flavor: MongoFlavor;
}

const hasPort = (host: string) => /:\d+$/.test(host) && !host.endsWith("]");

function buildConfig(flavor: MongoFlavor, input: ConnectInput, database: string): MongoConfig {
  let parts: MongoUriParts;

  const connectionString = input.connectionString?.trim();
  if (connectionString) {
    const parsed = parseMongoUri(connectionString);
    if (!parsed) throw new Error("The connection string must start with mongodb:// or mongodb+srv://");
    if (flavor === "documentdb" && parsed.scheme === "mongodb+srv" && !isAzureDocumentDb(parsed.hosts)) {
      throw new Error("Amazon DocumentDB does not support mongodb+srv:// connection strings");
    }
    parts = parsed;
  } else {
    const server = input.server.trim();
    if (!server) throw new Error("Server is required");
    if (isAzureDocumentDb(server) && !hasPort(server) && (!input.port || input.port === 27017)) {
      // The cluster name has only an SRV record, which supplies the real host
      // and port; nothing listens on MongoDB's default port.
      parts = { scheme: "mongodb+srv", hosts: server, query: "" };
    } else {
      // A single host takes the port field; a host list carries its own ports.
      const hosts = !server.includes(",") && input.port && !hasPort(server) ? `${server}:${input.port}` : server;
      parts = { scheme: "mongodb", hosts, query: "" };
    }
  }

  const azure = isAzureDocumentDb(parts.hosts);
  const hasOption = (name: string) => new RegExp(`(^|&)${name}=`, "i").test(parts.query);

  // The form's fields win over credentials embedded in the connection string.
  const fieldUser = input.username?.trim();
  const username = fieldUser || parts.username;
  // The form prefills the username from the string but leaves the password in
  // it, so the string's password still applies while the username is the same.
  const sameUser = !fieldUser || fieldUser === parts.username;
  const password = input.password || (sameUser ? parts.password : undefined);

  const options: Record<string, unknown> = {
    appName: "db-insight",
    maxPoolSize: 10,
    connectTimeoutMS: 15_000,
    serverSelectionTimeoutMS: 15_000,
  };

  if (username) options.auth = { username, password: password ?? "" };

  // These only ever switch TLS on: a connection string that asks for TLS is
  // never downgraded by an unticked box.
  if (input.encrypt) {
    options.tls = true;
    if (input.trustServerCertificate) options.tlsAllowInvalidCertificates = true;
  }
  const ca = input.tlsCA?.trim();
  if (ca) {
    options.tls = true;
    options.ca = [ca];
  }

  if (azure) {
    // Azure accepts only TLS connections and SCRAM-SHA-256 passwords.
    options.tls = true;
    if (username && !hasOption("authMechanism")) options.authMechanism = "SCRAM-SHA-256";
  }

  // Neither DocumentDB service wants retryable writes; the driver must be told.
  if ((flavor === "documentdb" || azure) && !hasOption("retryWrites")) {
    options.retryWrites = false;
  }

  return {
    // The path is kept because it names the default authentication database.
    uri: formatMongoUri({ ...parts, username: undefined, password: undefined }),
    options,
    database: database || parts.database || "",
    // The "documentdb" flavor is Amazon's dialect; Azure's follows MongoDB.
    flavor: azure ? "mongodb" : flavor,
  };
}

/** Connection errors can echo the connection string; never show a password. */
function sanitized(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(redactMongoUri(message));
}

const BASE_CAPABILITIES: DriverCapabilities = {
  // The database is the only namespace above a collection.
  schemas: false,
  storedProcedures: false,
  functions: false,
  identityColumns: false,
  computedColumns: false,
  columnComments: false,
  tableSizes: true,
  indexUsageStats: true,
  missingIndexAdvisor: false,
  // Indexes can be hidden from the planner but not rebuilt in place.
  indexDisableRebuild: false,
  includeColumns: false,
  filteredIndexes: true,
  serverUptime: true,
  sessionStatistics: false,
  windowsAuth: false,
  // One client reaches every database; no reconnect is needed to switch.
  databasePinnedToConnection: false,
  queryPlan: "explain-text",
  queryLanguage: "mongo-shell",
  views: true,
  triggers: false,
  foreignKeys: false,
  // Documents have no declared columns to alter.
  columnDdl: false,
  indexManagement: true,
  indexMaintenance: false,
  ddlPreview: false,
  inferredSchema: true,
  columnDistribution: true,
  inlineEdit: true,
};

const FLAVORS: Record<MongoFlavor, { label: string; capabilities: DriverCapabilities }> = {
  mongodb: { label: "MongoDB", capabilities: BASE_CAPABILITIES },
  // Built from AWS's documented differences; not verified against a cluster.
  documentdb: { label: "Amazon DocumentDB", capabilities: BASE_CAPABILITIES },
};

/**
 * One driver for MongoDB and Amazon DocumentDB. DocumentDB speaks the MongoDB
 * wire protocol, so the two differ only in connection defaults and in which
 * server commands are used for statistics; `flavor` selects those.
 */
export function createMongoDriver(flavor: MongoFlavor): DbDriver {
  const { label, capabilities } = FLAVORS[flavor];

  return {
    engine: flavor,
    label,
    capabilities,
    defaultPort: 27017,
    defaultSchema: "",
    bootstrapDatabase: undefined,
    formatterDialect: null,

    buildConfig: (input, database) => buildConfig(flavor, input, database),

    async createPool(config): Promise<PoolHandle> {
      const lib = await loadMongo();
      const { uri, options, database } = config as MongoConfig;
      const client = new lib.MongoClient(uri, options as never);
      try {
        await client.connect();
        // Fail fast on bad credentials, matching the other drivers.
        await client.db(database || "admin").command({ ping: 1 });
      } catch (err) {
        await client.close().catch(() => {});
        throw sanitized(err);
      }

      const poolState: MongoPoolState = {
        lib,
        client,
        db: client.db(database || "admin"),
        database: database || "admin",
        flavor,
        closed: false,
        cache: new Map(),
      };
      return { engine: flavor, raw: poolState };
    },

    async closePool(handle) {
      const s = state(handle);
      s.closed = true;
      await s.client.close();
    },

    // The client reconnects by itself; only an explicit close ends the pool.
    isConnected: (handle) => !state(handle).closed,

    query: (handle, text, _params, options) =>
      runScript(state(handle), text, { maxRows: options?.maxRows, timeoutMs: options?.timeoutMs }),

    /**
     * MongoDB has no read-only transaction to lean on, so the guard is checked
     * here as well as by the caller, and again per statement by the executor.
     */
    async readOnlyQuery(handle, text, { timeoutMs, maxRows }) {
      assertReadOnlyShell(text);
      return runScript(state(handle), text, { readOnly: true, timeoutMs, maxRows });
    },

    explain: (handle, text, mode) => explainScript(state(handle), text, mode),

    runNative: (handle, native) => runNative(state(handle), native),

    applyGridEdits: (handle, request) => applyGridEdits(state(handle), request),

    assertReadOnly: assertReadOnlyShell,

    async listDatabases(handle) {
      const s = state(handle);
      try {
        const admin = s.client.db("admin");
        const res = await admin
          .command({ listDatabases: 1, nameOnly: true, authorizedDatabases: true })
          .catch((err) => {
            // Azure DocumentDB rejects `authorizedDatabases` as an unknown
            // field. Only the names are read, so the bare command will do.
            if (!/authorizedDatabases|nameOnly/.test(String(err?.message))) throw err;
            return admin.command({ listDatabases: 1 });
          });
        const names = (res.databases as { name: string }[]).map((d) => d.name);
        // System databases last, as the other drivers do.
        return names.sort(
          (a, b) => Number(SYSTEM_DATABASES.has(a)) - Number(SYSTEM_DATABASES.has(b)) || a.localeCompare(b)
        );
      } catch (err) {
        throw sanitized(err);
      }
    },

    isSystemDatabase: (name) => SYSTEM_DATABASES.has(name),

    quoteId,

    introspection: mongoIntrospection,
    ddl: mongoDdl,
  };
}

export const mongoDriver = createMongoDriver("mongodb");
export const documentDbDriver = createMongoDriver("documentdb");
