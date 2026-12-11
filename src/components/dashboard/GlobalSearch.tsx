"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AtSign,
  Braces,
  Columns3,
  CornerDownLeft,
  Eye,
  FolderTree,
  KeyRound,
  ListOrdered,
  Loader2,
  Search,
  Sigma,
  Table2,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useEngine } from "@/contexts/engine-context";
import { useSchemaContext } from "@/contexts/schema-context";
import { useSessionCacheContext } from "@/contexts/session-cache-context";
import { fuzzyMatch, normalizeQuery } from "@/lib/fuzzy";
import { procedureHref, tableHref, triggerHref, viewHref } from "@/lib/nav-links";
import type {
  SearchConstraint,
  SearchIndex,
  StoredProcedureInfo,
  TableInfo,
  TriggerInfo,
} from "@/types/db";

/* ------------------------------------------------------------------ *
 * Items
 * ------------------------------------------------------------------ */

type Kind =
  | "schema"
  | "table"
  | "view"
  | "procedure"
  | "function"
  | "column"
  | "viewColumn"
  | "index"
  | "constraint"
  | "trigger"
  | "parameter";

/** Group order when scores tie, and the order groups are listed in. */
const KIND_ORDER: Kind[] = [
  "schema",
  "table",
  "view",
  "procedure",
  "function",
  "column",
  "viewColumn",
  "index",
  "constraint",
  "trigger",
  "parameter",
];
const KIND_RANK = new Map(KIND_ORDER.map((k, i) => [k, i]));

const KIND_ICON: Record<Kind, LucideIcon> = {
  schema: FolderTree,
  table: Table2,
  view: Eye,
  procedure: Braces,
  function: Sigma,
  column: Columns3,
  viewColumn: Columns3,
  index: ListOrdered,
  constraint: KeyRound,
  trigger: Zap,
  parameter: AtSign,
};

interface SearchItem {
  key: string;
  kind: Kind;
  name: string;
  /** Qualifier shown before the name and also matched against (`schema.table`). */
  context?: string;
  /** Muted trailing detail (data type, constraint type). */
  detail?: string;
  /** Schema the item lives in, for schema scoping. */
  schema: string;
  /** Where selecting it goes; absent for schema items, which scope instead. */
  href?: string;
}

interface SearchExtras {
  indexes: SearchIndex[];
  constraints: SearchConstraint[];
}

interface Hit {
  item: SearchItem;
  score: number;
  namePositions: number[];
  contextPositions: number[];
}

const PER_GROUP = 8;
const MAX_RESULTS = 60;
const EXTRAS_CACHE_KEY = "search-index";

function matchItem(q: string, item: SearchItem): Hit | null {
  const byName = fuzzyMatch(q, item.name);
  if (byName) {
    return { item, score: byName.score, namePositions: byName.positions, contextPositions: [] };
  }
  if (!item.context) return null;
  // `orders.id` style queries: match against the qualified name, ranked below name hits.
  const qualified = `${item.context}.${item.name}`;
  const byQualified = fuzzyMatch(q, qualified);
  if (!byQualified) return null;
  const split = item.context.length;
  return {
    item,
    score: byQualified.score * 0.6 - 5,
    contextPositions: byQualified.positions.filter((p) => p < split),
    namePositions: byQualified.positions.filter((p) => p > split).map((p) => p - split - 1),
  };
}

/* ------------------------------------------------------------------ *
 * Trigger button
 * ------------------------------------------------------------------ */

export function SearchTrigger({
  onClick,
  disabled,
}: {
  onClick?: () => void;
  disabled?: boolean;
}) {
  const [isMac, setIsMac] = useState(false);
  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform));
  }, []);

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex h-6 w-full items-center gap-2 rounded-md border bg-zinc-50 px-2 text-xs text-muted-foreground transition-colors hover:bg-zinc-100 hover:text-foreground disabled:opacity-60 dark:bg-zinc-900 dark:hover:bg-zinc-800"
    >
      <Search className="h-3 w-3 shrink-0" />
      <span className="truncate flex-1 text-left">Search tables, columns, indexes…</span>
      <kbd className="hidden sm:inline-flex items-center rounded border bg-background px-1 font-mono text-[10px] leading-4">
        {isMac ? "⌘" : "Ctrl"} K
      </kbd>
    </button>
  );
}

/* ------------------------------------------------------------------ *
 * Palette
 * ------------------------------------------------------------------ */

interface GlobalSearchProps {
  tables: TableInfo[];
  storedProcedures: StoredProcedureInfo[];
  triggers: TriggerInfo[];
}

export default function GlobalSearch({ tables, storedProcedures, triggers }: GlobalSearchProps) {
  const router = useRouter();
  const { capabilities } = useEngine();
  const { schemaData } = useSchemaContext();
  const { enabled, cache, refreshCount } = useSessionCacheContext();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Indexes and constraints are only fetched once the palette is first opened.
  const [activated, setActivated] = useState(false);
  const [extras, setExtras] = useState<SearchExtras | null>(null);
  const [extrasLoading, setExtrasLoading] = useState(false);

  const isSql = capabilities.queryLanguage === "sql";
  const tableNoun = isSql ? "Tables" : "Collections";
  const columnNoun = isSql ? "Columns" : "Fields";
  const showSchema = capabilities.schemas;

  /* Ctrl/⌘+K anywhere except inside Monaco, which uses Ctrl+K chords. */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k" || e.shiftKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".monaco-editor")) return;
      e.preventDefault();
      setOpen((o) => !o);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) setActivated(true);
  }, [open]);

  useEffect(() => {
    if (!activated) return;
    if (enabled) {
      const hit = cache.current.get(EXTRAS_CACHE_KEY) as SearchExtras | undefined;
      if (hit) {
        setExtras(hit);
        return;
      }
    }
    let cancelled = false;
    setExtrasLoading(true);
    fetch("/api/search-index")
      .then((r) => r.json())
      .then((json) => {
        if (cancelled || json.error) return;
        if (enabled) cache.current.set(EXTRAS_CACHE_KEY, json);
        setExtras(json);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setExtrasLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activated, enabled, refreshCount]);

  /* Every searchable object, rebuilt only when the underlying data changes. */
  const items = useMemo<SearchItem[]>(() => {
    const out: SearchItem[] = [];
    const qualify = (schema: string, name: string) => (showSchema ? `${schema}.${name}` : name);
    const viewNames = new Set(tables.filter((t) => t.type === "VIEW").map((t) => t.fullName));

    if (showSchema) {
      const schemas = new Set([
        ...tables.map((t) => t.schema),
        ...storedProcedures.map((p) => p.schema),
      ]);
      if (schemas.size > 1) {
        for (const schema of schemas) {
          out.push({ key: `schema:${schema}`, kind: "schema", name: schema, schema });
        }
      }
    }

    for (const t of tables) {
      const isView = t.type === "VIEW";
      if (isView && !capabilities.views) continue;
      out.push({
        key: `${isView ? "view" : "table"}:${t.fullName}`,
        kind: isView ? "view" : "table",
        name: t.name,
        context: showSchema ? t.schema : undefined,
        schema: t.schema,
        href: isView ? viewHref(t.fullName) : tableHref(t.fullName),
      });
    }

    for (const t of schemaData?.tables ?? []) {
      const fullName = `${t.schema}.${t.name}`;
      const isView = viewNames.has(fullName);
      if (isView && !capabilities.views) continue;
      for (const col of t.columns) {
        out.push({
          key: `col:${fullName}.${col.name}`,
          kind: isView ? "viewColumn" : "column",
          name: col.name,
          context: qualify(t.schema, t.name),
          detail: col.dataType,
          schema: t.schema,
          href: isView ? viewHref(fullName) : tableHref(fullName, "schema", { column: col.name }),
        });
      }
    }

    if (capabilities.storedProcedures) {
      for (const p of storedProcedures) {
        out.push({
          key: `sp:${p.fullName}`,
          kind: "procedure",
          name: p.name,
          context: showSchema ? p.schema : undefined,
          schema: p.schema,
          href: procedureHref(p.fullName),
        });
      }
    }

    const routines = [
      ...(capabilities.storedProcedures ? schemaData?.storedProcedures ?? [] : []),
      ...(capabilities.functions ? schemaData?.functions ?? [] : []),
    ];
    for (const r of routines) {
      const fullName = `${r.schema}.${r.name}`;
      // Functions have no page of their own; the editor is where they are used.
      const href = r.type === "PROCEDURE" ? procedureHref(fullName) : "/dashboard/editor";
      if (r.type === "FUNCTION") {
        out.push({
          key: `fn:${fullName}`,
          kind: "function",
          name: r.name,
          context: showSchema ? r.schema : undefined,
          schema: r.schema,
          href,
        });
      }
      for (const param of r.parameters ?? []) {
        if (!param.name) continue; // unnamed return-value rows
        out.push({
          key: `param:${fullName}.${param.name}`,
          kind: "parameter",
          name: param.name,
          context: qualify(r.schema, r.name),
          detail: param.dataType,
          schema: r.schema,
          href,
        });
      }
    }

    for (const idx of extras?.indexes ?? []) {
      const fullName = `${idx.schema}.${idx.tableName}`;
      out.push({
        key: `idx:${fullName}.${idx.indexName}`,
        kind: "index",
        name: idx.indexName,
        context: qualify(idx.schema, idx.tableName),
        schema: idx.schema,
        href: tableHref(fullName, "indexes", { index: idx.indexName }),
      });
    }

    for (const c of extras?.constraints ?? []) {
      const fullName = `${c.schema}.${c.tableName}`;
      out.push({
        key: `con:${fullName}.${c.constraintName}`,
        kind: "constraint",
        name: c.constraintName,
        context: qualify(c.schema, c.tableName),
        detail: c.constraintType,
        schema: c.schema,
        href: tableHref(fullName, "schema", { column: c.columnName }),
      });
    }

    if (capabilities.triggers) {
      for (const t of triggers) {
        out.push({
          key: `trg:${t.schema}.${t.tableName}.${t.name}`,
          kind: "trigger",
          name: t.name,
          context: qualify(t.schema, t.tableName),
          schema: t.schema,
          href: triggerHref(t),
        });
      }
    }

    return out;
  }, [tables, storedProcedures, triggers, schemaData, extras, capabilities, showSchema]);

  /* Ranked, grouped results for the (deferred) query. */
  const deferredQuery = useDeferredValue(query);
  const groups = useMemo(() => {
    const q = normalizeQuery(deferredQuery);
    if (!q) return [];
    const hits: Hit[] = [];
    for (const item of items) {
      if (scope && (item.kind === "schema" || item.schema !== scope)) continue;
      const hit = matchItem(q, item);
      if (hit) hits.push(hit);
    }
    hits.sort(
      (a, b) =>
        b.score - a.score ||
        KIND_RANK.get(a.item.kind)! - KIND_RANK.get(b.item.kind)! ||
        a.item.name.length - b.item.name.length,
    );

    // Group by kind, keeping groups in the order of their best hit.
    const byKind = new Map<Kind, Hit[]>();
    let total = 0;
    for (const hit of hits) {
      if (total >= MAX_RESULTS) break;
      const list = byKind.get(hit.item.kind) ?? [];
      if (list.length >= PER_GROUP) continue;
      list.push(hit);
      byKind.set(hit.item.kind, list);
      total++;
    }
    return [...byKind.entries()];
  }, [items, deferredQuery, scope]);

  const flat = useMemo(() => groups.flatMap(([, hits]) => hits), [groups]);

  useEffect(() => {
    setActive(0);
  }, [groups]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function reset() {
    setQuery("");
    setScope(null);
    setActive(0);
  }

  function choose(item: SearchItem) {
    if (item.kind === "schema") {
      setScope(item.name);
      setQuery("");
      return;
    }
    if (!item.href) return;
    setOpen(false);
    reset();
    router.push(item.href);
  }

  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (flat.length ? (i + 1) % flat.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (flat.length ? (i - 1 + flat.length) % flat.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = flat[active];
      if (hit) choose(hit.item);
    } else if (e.key === "Backspace" && !query && scope) {
      e.preventDefault();
      setScope(null);
    }
  }

  const groupLabel = (kind: Kind): string => {
    switch (kind) {
      case "schema":
        return "Schemas";
      case "table":
        return tableNoun;
      case "view":
        return "Views";
      case "procedure":
        return "Stored Procedures";
      case "function":
        return "Functions";
      case "column":
        return columnNoun;
      case "viewColumn":
        return "View Columns";
      case "index":
        return "Indexes";
      case "constraint":
        return "Constraints";
      case "trigger":
        return "Triggers";
      case "parameter":
        return "Parameters";
    }
  };

  let index = -1;

  return (
    <>
      <SearchTrigger onClick={() => setOpen(true)} />
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) reset();
        }}
      >
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="top-[12%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-2xl"
        >
          <DialogTitle className="sr-only">Search database objects</DialogTitle>

          {/* Input */}
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            {scope && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 font-mono text-xs text-primary">
                in: {scope}
                <button
                  type="button"
                  onClick={() => setScope(null)}
                  className="hover:text-foreground"
                  title="Remove schema filter"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder={`Search ${tableNoun.toLowerCase()}, ${columnNoun.toLowerCase()}, indexes, procedures…`}
              className="h-11 flex-1 min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              spellCheck={false}
              autoComplete="off"
            />
            {extrasLoading && (
              <Loader2
                className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground"
                aria-label="Loading indexes and constraints"
              />
            )}
          </div>

          {/* Results */}
          <div ref={listRef} className="max-h-[60vh] overflow-y-auto p-1.5">
            {!normalizeQuery(query) ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                Fuzzy search across {tableNoun.toLowerCase()}, {isSql ? "views, " : ""}
                {columnNoun.toLowerCase()}, indexes
                {isSql ? ", constraints, procedures, functions, parameters and triggers" : ""}.
                {showSchema && !scope && " Pick a schema result to search only inside it."}
              </p>
            ) : flat.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">No matches.</p>
            ) : (
              groups.map(([kind, hits]) => (
                <div key={kind} className="mb-1">
                  <p className="px-2 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {groupLabel(kind)}
                  </p>
                  {hits.map((hit) => {
                    index++;
                    const i = index;
                    const Icon = KIND_ICON[hit.item.kind];
                    const isActive = i === active;
                    return (
                      <button
                        key={hit.item.key}
                        type="button"
                        data-index={i}
                        onMouseMove={() => setActive(i)}
                        onClick={() => choose(hit.item)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm min-w-0",
                          isActive ? "bg-primary/10 text-foreground" : "text-zinc-700 dark:text-zinc-300",
                        )}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                          <span className="truncate font-mono text-[13px]">
                            <Highlighted text={hit.item.name} positions={hit.namePositions} />
                          </span>
                          {hit.item.context && (
                            <span className="truncate font-mono text-xs text-muted-foreground">
                              <Highlighted text={hit.item.context} positions={hit.contextPositions} />
                            </span>
                          )}
                        </span>
                        {hit.item.detail && (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                            {hit.item.detail}
                          </span>
                        )}
                        {isActive && (
                          <CornerDownLeft className="h-3 w-3 shrink-0 text-muted-foreground" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center gap-3 border-t px-3 py-1.5 text-[10px] text-muted-foreground">
            <span>↑↓ navigate</span>
            <span>↵ open</span>
            <span>esc close</span>
            {scope && <span>⌫ clear schema</span>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function Highlighted({ text, positions }: { text: string; positions: number[] }) {
  if (positions.length === 0) return <>{text}</>;
  const marked = new Set(positions);
  const parts: React.ReactNode[] = [];
  let run = "";
  let runMarked = false;
  const flush = (key: number) => {
    if (!run) return;
    parts.push(
      runMarked ? (
        <mark key={key} className="bg-transparent font-semibold text-primary">
          {run}
        </mark>
      ) : (
        <span key={key}>{run}</span>
      ),
    );
    run = "";
  };
  for (let i = 0; i < text.length; i++) {
    const m = marked.has(i);
    if (m !== runMarked) {
      flush(i);
      runMarked = m;
    }
    run += text[i];
  }
  flush(text.length);
  return <>{parts}</>;
}
