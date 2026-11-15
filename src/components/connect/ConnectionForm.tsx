"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Loader2, Database, ChevronRight, ChevronDown, ChevronUp, ArrowLeft, Check, Server, KeyRound, Monitor } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AuthMode, DbEngine } from "@/lib/db/types";
import { ENGINE_OPTIONS, engineDefaults } from "@/lib/engine-options";
import { firstHost, parseMongoUri } from "@/lib/mongo-uri";
import { SaveConnectionPromptModal } from "./SaveConnectionPromptModal";
import { SavedConnectionsList } from "./SavedConnectionsList";

type Step = "credentials" | "database";

interface Credentials {
  engine: DbEngine;
  authMode: AuthMode;
  server: string;
  port: string;       // string in UI, coerced to number or undefined on submit
  username: string;
  password: string;
  database: string;   // optional; connect here instead of the bootstrap database
  encrypt: boolean;
  trustServerCertificate: boolean;
  connectionString: string;   // MongoDB engines only; supplies hosts and options
  tlsCA: string;              // PEM text of a CA certificate to trust
}

export default function ConnectionForm() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("credentials");
  const [loading, setLoading] = useState(false);
  const [databases, setDatabases] = useState<string[]>([]);
  const [selectedDb, setSelectedDb] = useState("");
  const [filter, setFilter] = useState("");
  const [showSavePrompt, setShowSavePrompt] = useState(false);
  const [promptData, setPromptData] = useState<{ serverName: string; databaseName: string } | null>(null);
  const [savedCount, setSavedCount] = useState<number | null>(null);
  const [manualExpanded, setManualExpanded] = useState(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);

  const [creds, setCreds] = useState<Credentials>({
    engine: "sqlserver",
    authMode: "sql",
    server: "",
    port: "",
    username: "",
    password: "",
    database: "",
    encrypt: false,
    trustServerCertificate: false,
    connectionString: "",
    tlsCA: "",
  });


  function setField<K extends keyof Credentials>(field: K, value: Credentials[K]) {
    setCreds((prev) => ({ ...prev, [field]: value }));
  }

  /**
   * Switching engines has to clear an auth mode the new engine cannot perform —
   * only SQL Server supports Windows authentication.
   */
  function selectEngine(engine: DbEngine) {
    const next = engineDefaults(engine);
    setCreds((prev) => ({
      ...prev,
      engine,
      authMode: next.supportsWindowsAuth ? prev.authMode : "sql",
      // Engines that expect TLS start with it on; the user can still untick it.
      encrypt: next.defaultEncrypt ?? prev.encrypt,
      // Fields the new engine has no use for must not be sent along with it.
      connectionString: next.supportsConnectionString ? prev.connectionString : "",
      tlsCA: next.supportsCaCertificate ? prev.tlsCA : "",
    }));
  }

  /**
   * A pasted connection string fills in the fields it implies, so the summary
   * and the saved connection show a real host. The password stays inside the
   * string; typing one in the password field overrides it.
   */
  function handleConnectionStringChange(e: React.ChangeEvent<HTMLInputElement>) {
    const value = e.target.value;
    const parsed = parseMongoUri(value);
    setCreds((prev) => {
      if (!parsed) return { ...prev, connectionString: value };
      const single = !parsed.hosts.includes(",") ? firstHost(parsed.hosts) : null;
      return {
        ...prev,
        connectionString: value,
        server: single ? single.host : parsed.hosts,
        port: single?.port ? String(single.port) : "",
        username: parsed.username ?? prev.username,
        database: parsed.database ?? prev.database,
      };
    });
  }

  function handleInputChange(field: keyof Credentials) {
    return (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      setField(field, value as Credentials[typeof field]);
    };
  }

  function buildPayload() {
    return {
      engine: creds.engine,
      authMode: creds.authMode,
      server: creds.server.trim(),
      port: creds.port ? Number(creds.port) : undefined,
      username: creds.authMode === "sql" ? creds.username.trim() : undefined,
      password: creds.authMode === "sql" ? creds.password : undefined,
      encrypt: creds.encrypt,
      trustServerCertificate: creds.trustServerCertificate,
      connectionString: creds.connectionString.trim() || undefined,
      tlsCA: creds.tlsCA.trim() ? creds.tlsCA : undefined,
    };
  }

  async function handleFetchDatabases(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await fetch("/api/databases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...buildPayload(), database: creds.database.trim() || undefined }),
      });
      const data = await res.json();
      if (data.error) {
        toast.error(data.error);
      } else {
        const dbs: string[] = data.databases ?? [];
        setDatabases(dbs);
        const SYSTEM = new Set(engineDefaults(creds.engine).systemDatabases);
        const requested = creds.database.trim();
        setSelectedDb(
          (requested && dbs.includes(requested) ? requested : undefined) ??
            dbs.find((d) => !SYSTEM.has(d)) ?? dbs[0] ?? ""
        );
        setFilter("");
        setStep("database");
      }
    } catch {
      toast.error("Network error — is the app server running?");
    } finally {
      setLoading(false);
    }
  }

  async function handleConnect() {
    if (!selectedDb) return;
    setLoading(true);
    try {
      const res = await fetch("/api/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...buildPayload(), database: selectedDb }),
      });
      const data = await res.json();
      if (data.success) {
        toast.success(`Connected to ${data.databaseName}`);

        // Show save prompt if this is a new connection (not already saved)
        if (data.shouldPromptSave && data.askToSave) {
          setPromptData({
            serverName: data.serverName,
            databaseName: data.databaseName,
          });
          setShowSavePrompt(true);
          return;
        }

        router.refresh();
        router.push("/dashboard");
      } else {
        toast.error(data.error ?? "Connection failed");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setLoading(false);
    }
  }


  async function handleSavePrompt(data: { name: string; tag?: string; color?: string; database_name: string; dontShowAgain: boolean }) {
    try {
      const payload = {
        name: data.name,
        tag: data.tag,
        color: data.color,
        engine: creds.engine,
        server: creds.server,
        port: creds.port ? Number(creds.port) : undefined,
        auth_mode: creds.authMode,
        username: creds.authMode === "sql" ? creds.username : undefined,
        password: creds.authMode === "sql" ? creds.password : undefined,
        database_name: data.database_name,
        encrypt: creds.encrypt,
        trust_cert: creds.trustServerCertificate,
        connection_string: creds.connectionString.trim() || undefined,
        tls_ca: creds.tlsCA.trim() ? creds.tlsCA : undefined,
      };

      const res = await fetch("/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await res.json();
      if (result.success) {
        toast.success("Connection saved! Redirecting...");
        setShowSavePrompt(false);
        setPromptData(null);
        setTimeout(() => { router.refresh(); router.push("/dashboard"); }, 500);
      } else {
        throw new Error(result.error || "Failed to save connection");
      }
    } catch (err) {
      throw err instanceof Error ? err : new Error("Failed to save connection");
    }
  }

  async function handleConnectFromSaved(connectionId: string) {
    setLoading(true);
    setConnectingId(connectionId);
    try {
      const res = await fetch("/api/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId }),
      });
      const data = await res.json();
      if (data.success) {
        toast.success(`Connected to ${data.databaseName}`);
        router.refresh();
        router.push("/dashboard");
      } else {
        toast.error(data.error ?? "Connection failed");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setLoading(false);
      setConnectingId(null);
    }
  }

  const engineInfo = engineDefaults(creds.engine);
  const SYSTEM_DBS = new Set(engineInfo.systemDatabases);
  const filteredDbs = databases.filter((db) =>
    db.toLowerCase().includes(filter.toLowerCase())
  );
  const userDbs = filteredDbs.filter((db) => !SYSTEM_DBS.has(db));
  const systemDbs = filteredDbs.filter((db) => SYSTEM_DBS.has(db));

  const isSqlAuth = creds.authMode === "sql";
  const hasConnectionString = creds.connectionString.trim().length > 0;
  // A connection string may carry its own credentials, and some engines accept none.
  const credentialsRequired = !engineInfo.credentialsOptional && !hasConnectionString;

  return (
    <Card className="shadow-lg">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Database className="h-5 w-5" />
          {step === "credentials" ? "New Connection" : "Select Database"}
        </CardTitle>
        {/* Step indicator */}
        <CardDescription>
          <span className="flex items-center gap-2 text-xs">
            <span className={cn("flex items-center gap-1", step === "credentials" ? "text-primary font-medium" : "text-muted-foreground")}>
              <span className={cn("rounded-full w-4 h-4 flex items-center justify-center border text-[10px]",
                step === "credentials" ? "border-primary text-primary" : "bg-primary border-primary text-primary-foreground")}>
                {step === "database" ? <Check className="h-2.5 w-2.5" /> : "1"}
              </span>
              Credentials
            </span>
            <ChevronRight className="h-3 w-3 text-muted-foreground" />
            <span className={cn("flex items-center gap-1", step === "database" ? "text-primary font-medium" : "text-muted-foreground")}>
              <span className={cn("rounded-full w-4 h-4 flex items-center justify-center border text-[10px]",
                step === "database" ? "border-primary text-primary" : "border-muted-foreground")}>
                2
              </span>
              Database
            </span>
          </span>
        </CardDescription>
      </CardHeader>

      <CardContent>
        {step === "credentials" ? (
          <div className="space-y-4">
            {/* Saved Connections Quick Access */}
            <SavedConnectionsList
              onSelect={handleConnectFromSaved}
              isLoading={loading}
              connectingId={connectingId}
              onLoaded={(count) => {
                setSavedCount(count);
                if (count === 0) setManualExpanded(true);
              }}
            />

            {/* Manual connection toggle / divider */}
            {savedCount !== null && savedCount > 0 && (
              <button
                type="button"
                onClick={() => setManualExpanded((v) => !v)}
                className="flex w-full items-center justify-between rounded-md border border-dashed border-gray-300 dark:border-gray-700 px-3 py-2 text-sm text-gray-500 dark:text-gray-400 hover:border-gray-400 dark:hover:border-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors"
              >
                <span>Connect to a different server</span>
                {manualExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
            )}

            {manualExpanded && savedCount !== null && savedCount > 0 && (
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-gray-300 dark:border-gray-700" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-white dark:bg-zinc-950 px-2 text-gray-500">enter manually</span>
                </div>
              </div>
            )}

            {manualExpanded && <form onSubmit={handleFetchDatabases} className="space-y-4">
              {/* Engine selector */}
            <div className="space-y-1.5">
              <Label>Database Engine</Label>
              <div className="flex flex-col gap-1.5">
                {ENGINE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => selectEngine(opt.value)}
                    className={cn(
                      "flex items-start gap-3 rounded-md border p-3 text-left transition-colors",
                      creds.engine === opt.value
                        ? "border-primary bg-primary/5"
                        : "border-input hover:bg-muted/50"
                    )}
                  >
                    <Server className="h-4 w-4 mt-0.5 flex-shrink-0 text-muted-foreground" />
                    <div>
                      <p className="text-sm font-medium">{opt.label}</p>
                      <p className="text-xs text-muted-foreground">{opt.description}</p>
                    </div>
                  </button>
                ))}
              </div>
              {engineInfo.note && (
                <p className="text-xs text-amber-600 dark:text-amber-500">{engineInfo.note}</p>
              )}
            </div>

            {/* Connection string — engines that take a URI */}
            {engineInfo.supportsConnectionString && (
              <div className="space-y-1.5">
                <Label htmlFor="connectionString">
                  Connection string <span className="text-muted-foreground font-normal">(optional)</span>
                </Label>
                <Input
                  id="connectionString"
                  type="password"
                  placeholder="mongodb://user:password@host:27017/?replicaSet=rs0"
                  value={creds.connectionString}
                  onChange={handleConnectionStringChange}
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="text-[10px] text-muted-foreground">
                  Paste a mongodb:// or mongodb+srv:// URI to supply hosts and options such as replicaSet or
                  authSource. A username or password typed below overrides the one in the string.
                </p>
              </div>
            )}

            {/* Auth mode — only SQL Server offers Windows authentication */}
            {engineInfo.supportsWindowsAuth && (
              <div className="space-y-1.5">
                <Label>Authentication</Label>
                <div className="flex rounded-md border overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setField("authMode", "sql")}
                    className={cn(
                      "flex-1 flex items-center justify-center gap-1.5 py-2 text-sm transition-colors",
                      isSqlAuth
                        ? "bg-primary text-primary-foreground font-medium"
                        : "bg-background hover:bg-muted/50 text-muted-foreground"
                    )}
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    SQL Server Auth
                  </button>
                  <button
                    type="button"
                    onClick={() => setField("authMode", "windows")}
                    className={cn(
                      "flex-1 flex items-center justify-center gap-1.5 py-2 text-sm transition-colors border-l",
                      !isSqlAuth
                        ? "bg-primary text-primary-foreground font-medium"
                        : "bg-background hover:bg-muted/50 text-muted-foreground"
                    )}
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    Windows Auth
                  </button>
                </div>
                {!isSqlAuth && (
                  <p className="text-xs text-muted-foreground">
                    Uses the Windows/domain credentials of the process running this app.
                  </p>
                )}
              </div>
            )}

            {/* Server + Port */}
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="server">Server</Label>
                <Input
                  id="server"
                  placeholder="e.g., server.example.com"
                  value={creds.server}
                  onChange={handleInputChange("server")}
                  required={!hasConnectionString}
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="text-[10px] text-muted-foreground">
                  Enter your database server address
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="port">Port <span className="text-muted-foreground font-normal">(optional)</span></Label>
                <Input
                  id="port"
                  type="number"
                  placeholder={String(engineInfo.defaultPort)}
                  value={creds.port}
                  onChange={handleInputChange("port")}
                />
              </div>
            </div>

            {/* SQL Auth credentials — hidden for Windows Auth */}
            {isSqlAuth && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="username">
                    Username{" "}
                    {!credentialsRequired && <span className="text-muted-foreground font-normal">(optional)</span>}
                  </Label>
                  <Input
                    id="username"
                    placeholder="e.g., admin"
                    value={creds.username}
                    onChange={handleInputChange("username")}
                    required={credentialsRequired}
                    autoComplete="username"
                    spellCheck={false}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password">
                    Password{" "}
                    {!credentialsRequired && <span className="text-muted-foreground font-normal">(optional)</span>}
                  </Label>
                  <Input
                    id="password"
                    type="password"
                    value={creds.password}
                    onChange={handleInputChange("password")}
                    required={credentialsRequired}
                    autoComplete="current-password"
                  />
                </div>
              </>
            )}

            {/* Optional database — needed for contained users (e.g. Azure SQL) */}
            <div className="space-y-1.5">
              <Label htmlFor="database">Database <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <Input
                id="database"
                placeholder="e.g., mydb"
                value={creds.database}
                onChange={handleInputChange("database")}
                autoComplete="off"
                spellCheck={false}
              />
              <p className="text-[10px] text-muted-foreground">
                {engineInfo.supportsConnectionString
                  ? "Leave empty to choose from the databases you can access. Users are authenticated against the admin database unless the connection string sets authSource."
                  : "Required if your login has no access to the server's default database (e.g. an Azure SQL contained user)"}
              </p>
            </div>

            {/* Options */}
            <div className="space-y-2 rounded-md border p-3 bg-muted/30">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Options</p>
              <label className="flex items-center gap-2 cursor-pointer text-sm">
                <input type="checkbox" checked={creds.encrypt} onChange={handleInputChange("encrypt")} className="rounded" />
                <span>
                  Encrypt connection{" "}
                  <span className="text-xs text-muted-foreground">
                    {engineInfo.supportsConnectionString ? "(TLS)" : "(required for Azure SQL)"}
                  </span>
                </span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-sm">
                <input type="checkbox" checked={creds.trustServerCertificate} onChange={handleInputChange("trustServerCertificate")} className="rounded" />
                <span>Trust server certificate <span className="text-xs text-muted-foreground">(for self-signed certificates)</span></span>
              </label>
              {engineInfo.supportsCaCertificate && (
                <div className="space-y-1 pt-1">
                  <Label htmlFor="tlsCA" className="text-xs">
                    CA certificate <span className="text-muted-foreground font-normal">(optional, PEM)</span>
                  </Label>
                  <textarea
                    id="tlsCA"
                    value={creds.tlsCA}
                    onChange={(e) => setField("tlsCA", e.target.value)}
                    placeholder="-----BEGIN CERTIFICATE-----"
                    rows={3}
                    spellCheck={false}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-[11px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Paste the certificate authority to verify the server against, e.g. the Amazon RDS CA bundle
                    for DocumentDB. Supplying one turns TLS on.
                  </p>
                </div>
              )}
            </div>

            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Connecting…</>
              ) : (
                <>Next — fetch databases <ChevronRight className="ml-1 h-4 w-4" /></>
              )}
            </Button>

            <p className="text-xs text-center text-muted-foreground">
              Your password is AES-256 encrypted and saved to a local database so you can reconnect in one click — it never leaves your machine.
            </p>
            </form>}
            </div>
        ) : (
          <div className="space-y-4">
            {/* Connection summary */}
            <div className="flex items-center gap-2 p-2.5 rounded-md bg-muted/40 border text-sm">
              <Database className="h-4 w-4 text-muted-foreground flex-shrink-0" />
              <span className="font-mono text-xs truncate">{creds.server}{creds.port ? `:${creds.port}` : ""}</span>
              <span className="text-muted-foreground">·</span>
              <span className="text-xs text-muted-foreground">
                {creds.authMode === "windows"
                  ? "Windows Auth"
                  : creds.username || (hasConnectionString ? "connection string" : "no authentication")}
              </span>
              <Badge variant="secondary" className="text-[10px] ml-auto flex-shrink-0">
                {databases.length} db{databases.length !== 1 ? "s" : ""}
              </Badge>
            </div>

            {/* Filter */}
            {databases.length > 6 && (
              <Input
                placeholder="Filter databases…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                autoFocus
              />
            )}

            {/* Database list */}
            <div className="space-y-1 max-h-72 overflow-y-auto rounded-md border p-1">
              {userDbs.length > 0 && (
                <>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider px-2 py-1">
                    User Databases ({userDbs.length})
                  </p>
                  {userDbs.map((db) => (
                    <button
                      key={db}
                      type="button"
                      onClick={() => setSelectedDb(db)}
                      className={cn(
                        "w-full text-left px-3 py-2 rounded-md text-sm transition-colors flex items-center gap-2",
                        selectedDb === db
                          ? "bg-primary text-primary-foreground font-medium"
                          : "hover:bg-muted/60"
                      )}
                    >
                      <Database className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className="flex-1 truncate">{db}</span>
                      {selectedDb === db && <Check className="h-3.5 w-3.5" />}
                    </button>
                  ))}
                </>
              )}

              {systemDbs.length > 0 && (
                <>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider px-2 py-1 pt-2">
                    System Databases
                  </p>
                  {systemDbs.map((db) => (
                    <button
                      key={db}
                      type="button"
                      onClick={() => setSelectedDb(db)}
                      className={cn(
                        "w-full text-left px-3 py-2 rounded-md text-sm transition-colors flex items-center gap-2 text-muted-foreground",
                        selectedDb === db
                          ? "bg-primary text-primary-foreground"
                          : "hover:bg-muted/60"
                      )}
                    >
                      <Database className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className="flex-1 truncate">{db}</span>
                      {selectedDb === db && <Check className="h-3.5 w-3.5" />}
                    </button>
                  ))}
                </>
              )}

              {filteredDbs.length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-6">
                  No databases match &quot;{filter}&quot;
                </p>
              )}
            </div>

            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setStep("credentials")} disabled={loading}>
                <ArrowLeft className="h-4 w-4 mr-1" />
                Back
              </Button>
              <Button size="sm" className="flex-1" onClick={handleConnect} disabled={!selectedDb || loading}>
                {loading ? (
                  <><Loader2 className="h-4 w-4 animate-spin" />Connecting…</>
                ) : (
                  <>Connect<ChevronRight className="h-4 w-4" /></>
                )}
              </Button>
            </div>

            <SaveConnectionPromptModal
              isOpen={showSavePrompt}
              onClose={() => {
                setShowSavePrompt(false);
                setPromptData(null);
                router.push("/dashboard");
              }}
              onSave={handleSavePrompt}
              databaseName={promptData?.databaseName || ""}
              serverName={promptData?.serverName || ""}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
