/**
 * Minimal MongoDB connection-string handling, shared by the connection form
 * (to prefill fields from a pasted string) and the server (to merge the form's
 * fields into it). Browser-safe: no driver imports.
 *
 * A MongoDB URI is not a WHATWG URL — it may list several hosts — so it is
 * split by hand:
 *
 *   mongodb://[user[:password]@]host1[:port][,host2[:port]…][/[database][?options]]
 *   mongodb+srv://[user[:password]@]host[/[database][?options]]
 */

export interface MongoUriParts {
  scheme: "mongodb" | "mongodb+srv";
  username?: string;
  password?: string;
  /** Host list exactly as written: `a:27017,b:27017`. */
  hosts: string;
  /** Database in the path. For authentication it is the default `authSource`. */
  database?: string;
  /** Raw query string without the leading `?`. */
  query: string;
}

const SCHEME = /^(mongodb(?:\+srv)?):\/\//i;

export function isMongoUri(text: string): boolean {
  return SCHEME.test(text.trim());
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function parseMongoUri(input: string): MongoUriParts | null {
  const text = input.trim();
  const match = SCHEME.exec(text);
  if (!match) return null;

  const scheme = match[1].toLowerCase() as MongoUriParts["scheme"];
  let rest = text.slice(match[0].length);

  let query = "";
  const queryAt = rest.indexOf("?");
  if (queryAt >= 0) {
    query = rest.slice(queryAt + 1);
    rest = rest.slice(0, queryAt);
  }

  // Credentials may contain an unescaped "/", so find them before the path.
  let userInfo: string | undefined;
  const at = rest.lastIndexOf("@");
  if (at >= 0) {
    userInfo = rest.slice(0, at);
    rest = rest.slice(at + 1);
  }

  let database: string | undefined;
  const slash = rest.indexOf("/");
  if (slash >= 0) {
    database = decode(rest.slice(slash + 1)) || undefined;
    rest = rest.slice(0, slash);
  }

  const hosts = rest.trim();
  if (!hosts) return null;

  const parts: MongoUriParts = { scheme, hosts, database, query };
  if (userInfo !== undefined) {
    const colon = userInfo.indexOf(":");
    parts.username = decode(colon >= 0 ? userInfo.slice(0, colon) : userInfo) || undefined;
    if (colon >= 0) parts.password = decode(userInfo.slice(colon + 1));
  }
  return parts;
}

/** Rebuilds a URI. Credentials are left out unless `includeCredentials` is set. */
export function formatMongoUri(parts: MongoUriParts, includeCredentials = false): string {
  let auth = "";
  if (includeCredentials && parts.username) {
    auth = encodeURIComponent(parts.username);
    if (parts.password !== undefined) auth += `:${encodeURIComponent(parts.password)}`;
    auth += "@";
  }
  const path = parts.database ? `/${encodeURIComponent(parts.database)}` : parts.query ? "/" : "";
  return `${parts.scheme}://${auth}${parts.hosts}${path}${parts.query ? `?${parts.query}` : ""}`;
}

/**
 * Whether every host is an Azure DocumentDB cluster (formerly Azure Cosmos DB
 * for MongoDB vCore). Unrelated to Amazon DocumentDB despite the name.
 */
export function isAzureDocumentDb(hosts: string): boolean {
  return hosts
    .split(",")
    .every((h) => /\.mongocluster\.cosmos\.azure\.com$/i.test(firstHost(h).host));
}

/** First host and its port, for prefilling the form's single-host fields. */
export function firstHost(hosts: string): { host: string; port?: number } {
  const first = hosts.split(",")[0].trim();
  // Bracketed IPv6 literal: [::1]:27017
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(first);
  if (v6) return { host: `[${v6[1]}]`, port: v6[2] ? Number(v6[2]) : undefined };
  const colon = first.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(first.slice(colon + 1))) {
    return { host: first.slice(0, colon), port: Number(first.slice(colon + 1)) };
  }
  return { host: first };
}

/**
 * Hides the password of any MongoDB URI inside `text`. Driver errors can echo
 * the connection string, and those errors are shown to the user and logged.
 */
export function redactMongoUri(text: string): string {
  return text.replace(/(mongodb(?:\+srv)?:\/\/)([^\s/?#@]*):([^\s@]*)@/gi, "$1$2:***@");
}
