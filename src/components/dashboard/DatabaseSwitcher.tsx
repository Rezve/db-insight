"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, ChevronDown, ChevronRight, Database, Loader2, Plus, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useEngine } from "@/contexts/engine-context";
import { fuzzyMatch, normalizeQuery } from "@/lib/fuzzy";
import { ENGINE_OPTIONS } from "@/lib/engine-options";
import { Highlighted } from "@/components/dashboard/GlobalSearch";

/** Fired before a switch so components can flush unsaved state; see `flushBeforeSwitch`. */
export const BEFORE_SWITCH_EVENT = "dbinsight:before-switch";

export interface BeforeSwitchDetail {
  /** Register a promise the switch should wait for (e.g. a pending save). */
  waitUntil: (p: Promise<unknown>) => void;
}

export interface CurrentConnection {
  id: string;
  name: string;
  color?: string | null;
}

interface DatabaseSwitcherProps {
  serverName: string;
  databaseName: string;
  /** Shortened server label for the trigger. */
  serverLabel: string;
  /** The saved connection in use, when connected through one. */
  connection: CurrentConnection | null;
}

interface DbEntry {
  name: string;
  system: boolean;
}

interface SavedConnectionSummary {
  id: string;
  name: string;
  color?: string;
  engine?: string;
  server: string;
  port?: number;
  username?: string;
  database_name?: string;
}

type Row =
  | { kind: "db"; key: string; db: DbEntry; positions: number[] }
  | { kind: "toggle-system"; key: string; count: number }
  | { kind: "conn"; key: string; conn: SavedConnectionSummary; namePositions: number[] }
  | { kind: "new"; key: string };

function engineLabel(engine: string | undefined): string {
  return ENGINE_OPTIONS.find((o) => o.value === engine)?.label ?? "";
}

/** Lets listeners (the editor) flush pending saves before the session changes. */
async function flushBeforeSwitch(): Promise<void> {
  const pending: Promise<unknown>[] = [];
  const detail: BeforeSwitchDetail = { waitUntil: (p) => pending.push(p) };
  window.dispatchEvent(new CustomEvent<BeforeSwitchDetail>(BEFORE_SWITCH_EVENT, { detail }));
  // Never let a slow save block the switch indefinitely.
  await Promise.race([
    Promise.allSettled(pending),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
}

export default function DatabaseSwitcher({
  serverName,
  databaseName,
  serverLabel,
  connection,
}: DatabaseSwitcherProps) {
  const { engineLabel: currentEngineLabel } = useEngine();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [databases, setDatabases] = useState<DbEntry[]>([]);
  const [canList, setCanList] = useState(true);
  const [connections, setConnections] = useState<SavedConnectionSummary[]>([]);
  const [showSystem, setShowSystem] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  /* Ctrl/⌘+Shift+D anywhere except inside Monaco. */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== "d") return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".monaco-editor")) return;
      e.preventDefault();
      setOpen((o) => !o);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* Reload both lists on every open so they are never stale. */
  useEffect(() => {
    if (!open) return;
    setFilter("");
    setActiveIndex(0);
    setLoading(true);
    let cancelled = false;

    Promise.all([
      fetch("/api/session/databases").then(async (r) => {
        if (r.status === 401) throw new Error("expired");
        return r.json();
      }),
      fetch("/api/connections")
        .then((r) => (r.ok ? r.json() : { connections: [] }))
        .catch(() => ({ connections: [] })),
    ])
      .then(([dbData, connData]) => {
        if (cancelled) return;
        setDatabases(dbData.databases ?? []);
        setCanList(dbData.canList !== false);
        setConnections(connData.connections ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof Error && err.message === "expired") {
          void handleExpired();
          return;
        }
        setDatabases([{ name: databaseName, system: false }]);
        setCanList(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const rows = useMemo<Row[]>(() => {
    const q = normalizeQuery(filter);
    const out: Row[] = [];

    if (q) {
      // Filtering searches system databases too, so `master` is one keystroke away.
      const dbHits = databases
        .map((db) => ({ db, m: fuzzyMatch(q, db.name) }))
        .filter((h) => h.m)
        .sort((a, b) => b.m!.score - a.m!.score);
      for (const { db, m } of dbHits) {
        out.push({ kind: "db", key: `db:${db.name}`, db, positions: m!.positions });
      }
      const connHits = connections
        .map((conn) => {
          const byName = fuzzyMatch(q, conn.name);
          const byServer = byName ? null : fuzzyMatch(q, conn.server);
          return { conn, score: byName?.score ?? byServer?.score ?? null, positions: byName?.positions ?? [] };
        })
        .filter((h) => h.score !== null)
        .sort((a, b) => b.score! - a.score!);
      for (const { conn, positions } of connHits) {
        out.push({ kind: "conn", key: `conn:${conn.id}`, conn, namePositions: positions });
      }
    } else {
      const user = databases.filter((d) => !d.system);
      const system = databases.filter((d) => d.system);
      for (const db of user) out.push({ kind: "db", key: `db:${db.name}`, db, positions: [] });
      if (system.length > 0) {
        out.push({ kind: "toggle-system", key: "toggle-system", count: system.length });
        if (showSystem) {
          for (const db of system) out.push({ kind: "db", key: `db:${db.name}`, db, positions: [] });
        }
      }
      for (const conn of connections) {
        out.push({ kind: "conn", key: `conn:${conn.id}`, conn, namePositions: [] });
      }
    }

    out.push({ kind: "new", key: "new" });
    return out;
  }, [filter, databases, connections, showSystem]);

  useEffect(() => {
    setActiveIndex((i) => Math.min(i, rows.length - 1));
  }, [rows.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  async function handleExpired() {
    toast.error("Session expired, please reconnect");
    await fetch("/api/disconnect", { method: "POST" }).catch(() => {});
    window.location.assign("/connect");
  }

  const runSwitch = useCallback(
    async (key: string, label: string, request: () => Promise<Response>) => {
      setSwitchingKey(key);
      try {
        await flushBeforeSwitch();
        const res = await request();
        if (res.status === 401) {
          await handleExpired();
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Connection failed");
        }
        // Full load: resets schema, caches, sidebar and editor tabs for the new database.
        window.location.assign("/dashboard");
      } catch (err) {
        toast.error(`Couldn't switch to ${label}: ${err instanceof Error ? err.message : "unknown error"}`);
        setSwitchingKey(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  /** The saved connection in use, still on its own database (else clicking it goes back there). */
  function isInUse(conn: SavedConnectionSummary): boolean {
    return conn.id === connection?.id && (!conn.database_name || conn.database_name === databaseName);
  }

  function activate(row: Row) {
    if (switchingKey) return;
    switch (row.kind) {
      case "toggle-system":
        setShowSystem((s) => !s);
        return;
      case "new":
        setOpen(false);
        window.location.assign("/connect?new=1");
        return;
      case "db":
        if (row.db.name === databaseName) return;
        void runSwitch(row.key, row.db.name, () =>
          fetch("/api/session/switch-database", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ database: row.db.name }),
          })
        );
        return;
      case "conn":
        if (isInUse(row.conn)) return;
        void runSwitch(row.key, row.conn.name, () =>
          fetch("/api/connect", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ connectionId: row.conn.id }),
          })
        );
        return;
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % rows.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + rows.length) % rows.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = rows[activeIndex];
      if (row) activate(row);
    }
  }

  const firstConnIndex = rows.findIndex((r) => r.kind === "conn");
  const newIndex = rows.length - 1;
  const hasDbRows = rows.some((r) => r.kind === "db" || r.kind === "toggle-system");
  const noMatches = !!filter.trim() && rows.length === 1;

  return (
    <Popover open={open} onOpenChange={(o) => !switchingKey && setOpen(o)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors hover:bg-muted data-[state=open]:bg-muted"
          title={`${serverName} / ${databaseName}\nSwitch database (Ctrl+Shift+D)`}
        >
          {connection ? (
            <>
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-muted-foreground"
                style={connection.color ? { backgroundColor: connection.color } : undefined}
              />
              <span className="max-w-[10rem] truncate font-medium">{connection.name}</span>
              <span className="text-muted-foreground">·</span>
            </>
          ) : (
            <Database className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-muted-foreground">{serverLabel}</span>
          <span className="text-muted-foreground">/</span>
          <span className="truncate font-mono font-medium">{databaseName}</span>
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        className="w-80 overflow-hidden p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).querySelector("input")?.focus();
        }}
      >
        <div className="flex items-center gap-2 border-b px-3">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Find database or connection…"
            className="h-9 flex-1 min-w-0 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            disabled={!!switchingKey}
          />
        </div>

        <div ref={listRef} className="max-h-[60vh] overflow-y-auto p-1.5">
          {loading ? (
            <LoadingRows serverLabel={serverLabel} engineLabel={currentEngineLabel} />
          ) : noMatches ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              No databases or connections match &ldquo;{filter.trim()}&rdquo;
            </p>
          ) : (
            rows.map((row, index) => {
              const active = index === activeIndex;
              const disabled = !!switchingKey && switchingKey !== row.key;
              const switching = switchingKey === row.key;
              const common = {
                "data-index": index,
                onMouseMove: () => setActiveIndex(index),
                onClick: () => activate(row),
                disabled,
                className: cn(
                  "flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs disabled:opacity-50",
                  active && !disabled && "bg-accent text-accent-foreground"
                ),
              } as const;

              const header =
                index === 0 && hasDbRows ? (
                  <SectionLabel key="h-db">
                    Databases · {serverLabel} ({currentEngineLabel})
                  </SectionLabel>
                ) : index === firstConnIndex ? (
                  <SectionLabel key="h-conn" divider={hasDbRows}>
                    Saved connections
                  </SectionLabel>
                ) : index === newIndex ? (
                  <div key="h-new" className="my-1 border-t" />
                ) : null;

              let body: React.ReactNode;
              if (row.kind === "db") {
                const current = row.db.name === databaseName;
                body = (
                  <button type="button" {...common}>
                    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                      {switching ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : current ? (
                        <Check className="h-3.5 w-3.5 text-primary" />
                      ) : null}
                    </span>
                    <span className={cn("flex-1 truncate font-mono text-[13px]", row.db.system && "text-muted-foreground")}>
                      {switching ? "Switching…" : <Highlighted text={row.db.name} positions={row.positions} />}
                    </span>
                    {current && <span className="shrink-0 text-[10px] text-muted-foreground">current</span>}
                    {!current && row.db.system && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">system</span>
                    )}
                  </button>
                );
              } else if (row.kind === "toggle-system") {
                body = (
                  <button type="button" {...common} className={cn(common.className, "text-muted-foreground")}>
                    {showSystem ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span>
                      {showSystem ? "Hide" : "Show"} system databases ({row.count})
                    </span>
                  </button>
                );
              } else if (row.kind === "conn") {
                const inUse = isInUse(row.conn);
                const engine = engineLabel(row.conn.engine);
                body = (
                  <button type="button" {...common} className={cn(common.className, "items-start py-1.5")}>
                    <span className="mt-1 flex h-2 w-3.5 shrink-0 items-center justify-center">
                      {switching ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <span
                          className="h-2 w-2 rounded-full bg-muted-foreground"
                          style={row.conn.color ? { backgroundColor: row.conn.color } : undefined}
                        />
                      )}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">
                        {switching ? "Switching…" : <Highlighted text={row.conn.name} positions={row.namePositions} />}
                      </span>
                      <span className="truncate text-[11px] text-muted-foreground">
                        {engine && `${engine} · `}
                        {row.conn.server}
                        {row.conn.port ? `:${row.conn.port}` : ""}
                        {row.conn.username ? ` (${row.conn.username})` : ""}
                      </span>
                    </span>
                    {inUse && <span className="mt-0.5 shrink-0 text-[10px] text-muted-foreground">in use</span>}
                  </button>
                );
              } else {
                body = (
                  <button type="button" {...common}>
                    <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span>New connection…</span>
                  </button>
                );
              }

              return (
                <div key={row.key}>
                  {header}
                  {body}
                  {row.kind === "db" && !canList && index === 0 && (
                    <p className="px-2 pb-1 pt-0.5 text-[11px] text-muted-foreground">
                      This login can&rsquo;t list other databases
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SectionLabel({ children, divider }: { children: React.ReactNode; divider?: boolean }) {
  return (
    <p
      className={cn(
        "truncate px-2 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground",
        divider && "mt-1 border-t pt-2"
      )}
    >
      {children}
    </p>
  );
}

function LoadingRows({ serverLabel, engineLabel }: { serverLabel: string; engineLabel: string }) {
  return (
    <>
      <SectionLabel>
        Databases · {serverLabel} ({engineLabel})
      </SectionLabel>
      {[0, 1, 2].map((i) => (
        <Skeleton key={`d${i}`} className="mx-2 my-1.5 h-3.5" style={{ width: `${60 - i * 12}%` }} />
      ))}
      <SectionLabel divider>Saved connections</SectionLabel>
      {[0, 1, 2].map((i) => (
        <Skeleton key={`c${i}`} className="mx-2 my-1.5 h-6" style={{ width: `${75 - i * 10}%` }} />
      ))}
    </>
  );
}
