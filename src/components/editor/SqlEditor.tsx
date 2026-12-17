"use client";

import { useRef, useState, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useEditorFontSize } from "@/hooks/use-editor-font-size";
import { useEditorThemeContext } from "@/contexts/editor-theme-context";
import { ensureMonacoThemeLoaded } from "@/lib/editor-themes";
import { useSchemaContext } from "@/contexts/schema-context";
import dynamic from "next/dynamic";
import type { editor, languages, IRange } from "monaco-editor";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Play, Clock, BarChart2, Network, GitCompare, Pin, PinOff, WandSparkles, X, Check } from "lucide-react";
import { format as formatSql } from "sql-formatter";
import ResultsTable from "./ResultsTable";
import type { EjsonDocument } from "@/lib/ejson-view";
import StatisticsPanel from "./StatisticsPanel";
import QueryPlanVisualizer from "./QueryPlanVisualizer";
import QueryPlanText from "./QueryPlanText";
import CompareView from "./CompareView";
import QueryPickerModal from "./QueryPickerModal";
import QueryLogPanel from "./QueryLogPanel";
import type { SchemaData, SchemaTable, SchemaRoutine, ColumnInfo, QueryLogEntry } from "@/types/db";
import {
  analyzeQueryAt,
  collectDiagnostics,
  resolveQualifier,
  tokenize,
  type SqlToken,
  setKeywordDialect,
  type SchemaIndex,
} from "@/lib/sql-intellisense";
import { useEngine } from "@/contexts/engine-context";
import { parseScript } from "@/lib/mongo-shell/parser";
import { printScript } from "@/lib/mongo-shell/print";
import { splitShellStatements } from "@/lib/mongo-shell/split";
import {
  MONGO_LANGUAGE_ID,
  registerMongoLanguage,
  setShellSchemaSource,
  shellDiagnostics,
  type ShellSchema,
} from "@/lib/mongo-shell/monaco";

// Monaco must not be SSR'd
const MonacoEditor = dynamic(() => import("@monaco-editor/react"), { ssr: false });

interface QueryResult {
  columns: { name: string; dataType: string }[];
  rows: Record<string, unknown>[];
  rowCount: number;
  durationMs: number;
  truncated: boolean;
  error?: string;
  lineNumber?: number;
  rowsAffected?: number[];
  statistics?: string[];
  planXml?: string;
  /** EXPLAIN output for engines without a structured plan model. */
  planText?: string;
  /** Set when the rows can be edited in place by key (see ResultsTable). */
  editTarget?: { table: string; rowKeys: string[]; readOnlyColumns: string[] };
  /** The unflattened documents, as canonical Extended JSON (MongoDB). */
  documents?: (EjsonDocument | null)[];
}

interface SqlEditorProps {
  tabId: string;
  sql: string;
  onSqlChange: (sql: string) => void;
  result: QueryResult | null;
  resultSql: string | null;
  onResultChange: (result: QueryResult | null) => void;
  previousResult: QueryResult | null;
  previousSql: string | null;
  onRunComplete: (
    result: QueryResult,
    resultSql: string,
    previousResult: QueryResult | null,
    previousSql: string | null
  ) => void;
  baselinePinned: boolean;
  baselinePinnedAt: number | null;
  onPinBaselineChange: (pinned: boolean) => void;
  running: boolean;
  onRunningChange: (running: boolean) => void;
  statsEnabled: boolean;
  onStatsEnabledChange: (v: boolean) => void;
  planMode: "off" | "actual" | "estimated";
  onPlanModeChange: (v: "off" | "actual" | "estimated") => void;
  compareEnabled: boolean;
  onCompareEnabledChange: (v: boolean) => void;
  activeResultTab: string;
  onActiveResultTabChange: (tab: string) => void;
  databaseName: string;
  logs: QueryLogEntry[];
  onAppendLog: (entry: Omit<QueryLogEntry, "id">) => void;
  onClearLogs: () => void;
}

function extractTableNameTokens(
  sql: string,
  index: SchemaIndex
): Array<{ token: SqlToken; tableKey: string }> {
  const tokens = tokenize(sql).filter((t) => t.kind !== "comment");
  const TABLE_INTRO = new Set(["FROM", "JOIN", "UPDATE", "INTO"]);
  const JOIN_MODS = new Set(["INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS"]);
  const results: Array<{ token: SqlToken; tableKey: string }> = [];

  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.kind === "keyword" && JOIN_MODS.has(t.value)) { i++; continue; }

    if (t.kind === "keyword" && TABLE_INTRO.has(t.value)) {
      i++;
      while (i < tokens.length && tokens[i].kind === "keyword" && JOIN_MODS.has(tokens[i].value)) i++;

      let expectTable = true;
      while (expectTable) {
        expectTable = false;
        if (i >= tokens.length || tokens[i].kind !== "identifier") break;

        const first = tokens[i];
        let tableToken: SqlToken;
        let tableKey: string;

        if (tokens[i + 1]?.kind === "dot" && tokens[i + 2]?.kind === "identifier") {
          tableToken = tokens[i + 2];
          tableKey = `${first.value.toLowerCase()}.${tableToken.value.toLowerCase()}`;
          i += 3;
        } else {
          tableToken = first;
          tableKey = first.value.toLowerCase();
          i += 1;
        }

        if (index.tablesByKey.has(tableKey)) {
          results.push({ token: tableToken, tableKey });
        }

        if (i < tokens.length && tokens[i].kind === "keyword" && tokens[i].value === "AS") i += 2;
        else if (i < tokens.length && tokens[i].kind === "identifier" && tokens[i + 1]?.kind !== "dot") i++;

        if (i < tokens.length && tokens[i].kind === "comma") {
          i++;
          expectTable = true;
        }
      }
      continue;
    }
    i++;
  }
  return results;
}

const PLAN_OPTIONS = [
  { value: "off" as const, label: "Off", description: "No plan captured" },
  { value: "actual" as const, label: "Actual Plan", description: "Executes query · returns data + plan" },
  { value: "estimated" as const, label: "Estimated Plan", description: "Shows plan without executing" },
];

function PlanModeSelector({
  planMode,
  onPlanModeChange,
}: {
  planMode: "off" | "actual" | "estimated";
  onPlanModeChange: (v: "off" | "actual" | "estimated") => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onEsc);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => setOpen((v) => !v)}
        className={`h-7 w-7 p-0 hover:ring-1 hover:ring-border ${
          planMode === "actual"
            ? "bg-accent text-accent-foreground"
            : planMode === "estimated"
            ? "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
            : ""
        }`}
        title="Query Plan"
      >
        <Network className="h-3.5 w-3.5" />
      </Button>
      {open && (
        <div
          className="absolute left-0 top-8 z-50 w-60 rounded-lg border bg-popover text-popover-foreground shadow-lg p-1"
          role="menu"
        >
          <p className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Query Plan
          </p>
          {PLAN_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              role="menuitemradio"
              aria-checked={planMode === opt.value}
              className={`w-full flex items-start gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-accent ${
                planMode === opt.value ? "bg-accent/60" : ""
              }`}
              onClick={() => { onPlanModeChange(opt.value); setOpen(false); }}
            >
              <Check
                className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-primary transition-opacity ${
                  planMode === opt.value ? "opacity-100" : "opacity-0"
                }`}
              />
              <div>
                <p className="text-xs font-medium leading-tight">{opt.label}</p>
                <p className="text-[11px] text-muted-foreground leading-tight mt-0.5">{opt.description}</p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function SqlEditor({
  tabId,
  sql,
  onSqlChange,
  result,
  resultSql,
  onResultChange,
  previousResult,
  previousSql,
  onRunComplete,
  baselinePinned,
  baselinePinnedAt,
  onPinBaselineChange,
  running,
  onRunningChange,
  statsEnabled,
  onStatsEnabledChange,
  planMode,
  onPlanModeChange,
  compareEnabled,
  onCompareEnabledChange,
  activeResultTab,
  onActiveResultTabChange,
  databaseName,
  logs,
  onAppendLog,
  onClearLogs,
}: SqlEditorProps) {
  const { capabilities, formatterDialect } = useEngine();
  // MongoDB engines use mongosh syntax: a different language id, parser-based
  // diagnostics and formatting, and none of the SQL token analysis below.
  const isMongo = capabilities.queryLanguage === "mongo-shell";
  const isMongoRef = useRef(isMongo);
  isMongoRef.current = isMongo;

  // Autocomplete keywords follow the connected engine's dialect.
  useEffect(() => {
    if (formatterDialect) setKeywordDialect(formatterDialect);
  }, [formatterDialect]);

  function formatDuration(ms: number): string {
    if (ms < 1000) return `${ms}ms`;
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const rem = ms % 1000;
    if (m > 0) return `${m}m ${s}s ${rem}ms`;
    return `${s}s ${rem}ms`;
  }

  const router = useRouter();
  const { fontSize: editorFontSize, setFontSize, min: minFontSize, max: maxFontSize } = useEditorFontSize();
  const { monacoThemeId } = useEditorThemeContext();
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const tableDecorationsRef = useRef<editor.IEditorDecorationsCollection | null>(null);
  const updateTableDecorationsRef = useRef<() => void>(() => {});
  const abortRef = useRef<AbortController | null>(null);
  const monacoRef = useRef<typeof import("monaco-editor") | null>(null);
  const { schemaData: contextSchemaData, schemaIndex: contextSchemaIndex } = useSchemaContext();
  const schemaRef = useRef<SchemaData | null>(null);
  const schemaIndexRef = useRef<SchemaIndex | null>(null);
  const providersRegisteredRef = useRef(false);
  const diagTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleCallbackRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragState = useRef<{ startY: number; startHeight: number } | null>(null);
  const prevTabId = useRef(tabId);
  const runQueryRef = useRef<(queryText?: string) => Promise<void>>(async () => {});
  const wheelHandlerRef = useRef<((e: WheelEvent) => void) | null>(null);
  const contentListenerRef = useRef<{ dispose(): void } | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [editorHeightPx, setEditorHeightPx] = useState(260);
  const queryStartRef = useRef<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [queryPickerOpen, setQueryPickerOpen] = useState(false);
  const [queryPickerOptions, setQueryPickerOptions] = useState<string[]>([]);
  const [queryPickerDefaultIndex, setQueryPickerDefaultIndex] = useState(0);


  // Sync schema from shared context (fetched once for all tabs)
  useEffect(() => {
    if (!contextSchemaData || !contextSchemaIndex) return;
    schemaRef.current = contextSchemaData;
    schemaIndexRef.current = contextSchemaIndex;
    if (isMongo) {
      const shellSchema: ShellSchema = {
        collections: contextSchemaData.tables.map((t) => ({
          name: t.name,
          fields: t.columns.map((c) => ({ name: c.name, dataType: c.dataType })),
        })),
      };
      setShellSchemaSource(() => shellSchema);
    }
    runDiagnostics();
    updateTableDecorationsRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextSchemaData, contextSchemaIndex]);

  const runDiagnostics = useCallback(() => {
    const editorInstance = editorRef.current;
    const monacoInstance = monacoRef.current;
    const index = schemaIndexRef.current;
    if (!editorInstance || !monacoInstance) return;
    const model = editorInstance.getModel();
    if (!model) return;
    if (!isMongoRef.current && !index) {
      monacoInstance.editor.setModelMarkers(model, "sql-intellisense", []);
      return;
    }
    const text = model.getValue();
    // Shell syntax is checked by the same parser that will run it; SQL gets
    // the schema-aware checks, which need the schema index.
    const diags = isMongoRef.current ? shellDiagnostics(text) : collectDiagnostics(text, index!);
    const markers = diags.map((d) => {
      const startPos = model.getPositionAt(d.start);
      const endPos = model.getPositionAt(d.end);
      return {
        severity: monacoInstance.MarkerSeverity.Error,
        message: d.message,
        startLineNumber: startPos.lineNumber,
        startColumn: startPos.column,
        endLineNumber: endPos.lineNumber,
        endColumn: endPos.column,
        source: "sql-intellisense",
      };
    });
    monacoInstance.editor.setModelMarkers(model, "sql-intellisense", markers);
  }, []);

  const scheduleDiagnostics = useCallback(() => {
    if (diagTimerRef.current) clearTimeout(diagTimerRef.current);
    if (idleCallbackRef.current) cancelIdleCallback(idleCallbackRef.current);
    diagTimerRef.current = setTimeout(() => {
      if (typeof requestIdleCallback !== "undefined") {
        idleCallbackRef.current = requestIdleCallback(() => runDiagnostics(), { timeout: 500 });
      } else {
        runDiagnostics();
      }
    }, 150);
  }, [runDiagnostics]);

  // Clean up editor listeners when this tab unmounts
  useEffect(() => {
    return () => {
      contentListenerRef.current?.dispose();
      const domNode = editorRef.current?.getDomNode();
      if (domNode && wheelHandlerRef.current) {
        domNode.removeEventListener("wheel", wheelHandlerRef.current);
      }
    };
  }, []);

  // Sync Monaco content when switching tabs
  useEffect(() => {
    if (prevTabId.current !== tabId && editorRef.current) {
      editorRef.current.setValue(sql);
      const lineCount = editorRef.current.getModel()?.getLineCount() ?? 1;
      editorRef.current.revealLine(lineCount);
      prevTabId.current = tabId;
    }
  }, [tabId, sql]);

  // Apply the selected editor color theme, loading it on demand if needed
  useEffect(() => {
    const monacoInstance = monacoRef.current;
    if (!monacoInstance) return;
    let cancelled = false;
    ensureMonacoThemeLoaded(monacoInstance, monacoThemeId).then(() => {
      if (!cancelled) monacoInstance.editor.setTheme(monacoThemeId);
    });
    return () => {
      cancelled = true;
    };
  }, [monacoThemeId]);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      if (queryStartRef.current !== null) {
        setElapsedMs(Date.now() - queryStartRef.current);
      }
    }, 100);
    return () => clearInterval(id);
  }, [running]);

  const registerProviders = useCallback(
    (monacoInstance: typeof import("monaco-editor")) => {
      if (providersRegisteredRef.current) return;
      providersRegisteredRef.current = true;
      // The mongosh language registers its own providers before the editor mounts.
      if (isMongoRef.current) return;

      const TOP_LEVEL_KEYWORDS = [
        "SELECT", "INSERT", "UPDATE", "DELETE", "EXEC", "EXECUTE", "WITH",
        "DECLARE", "IF", "BEGIN", "CREATE", "ALTER", "DROP", "USE", "TRUNCATE",
      ];
      const CLAUSE_KEYWORDS = [
        "AND", "OR", "NOT", "IN", "LIKE", "BETWEEN", "IS NULL", "IS NOT NULL",
        "CASE", "WHEN", "THEN", "ELSE", "END", "CAST", "CONVERT", "ISNULL",
        "COALESCE", "COUNT", "SUM", "AVG", "MIN", "MAX", "DISTINCT",
      ];

      monacoInstance.languages.registerCompletionItemProvider("sql", {
        triggerCharacters: [" ", ".", "(", ","],
        provideCompletionItems: (model, position) => {
          const index = schemaIndexRef.current;
          if (!index) return { suggestions: [] };

          const offset = model.getOffsetAt(position);
          const text = model.getValue();

          // Skip suggestions inside line comments or string literals
          const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
          const lineUpToCursor = text.slice(lineStart, offset);
          if (lineUpToCursor.includes("--")) return { suggestions: [] };
          if ((lineUpToCursor.match(/'/g) ?? []).length % 2 === 1) return { suggestions: [] };

          const ctx = analyzeQueryAt(text, offset, index);

          const word = model.getWordUntilPosition(position);
          const range: IRange = {
            startLineNumber: position.lineNumber,
            endLineNumber: position.lineNumber,
            startColumn: word.startColumn,
            endColumn: word.endColumn,
          };

          // Compute a replace range covering the full [schema].[table] reference at the cursor
          // so that accepting a table suggestion replaces the entire existing qualified name
          // (e.g. [dbo].[OldTable] → [dbo].[NewTable]) instead of appending or double-inserting.
          // The Monaco dual-range { insert, replace } keeps normal word-based filtering while
          // using the wider replace range for the actual text substitution.
          const _tStart = ctx.currentWord.start;
          let _rStart = _tStart;
          {
            let j = _tStart - 1;
            while (j >= 0 && text[j] === " ") j--;
            if (j >= 0 && text[j] === ".") {
              j--;
              while (j >= 0 && text[j] === " ") j--;
              if (j >= 0 && text[j] === "]") {
                while (j >= 0 && text[j] !== "[") j--;
                _rStart = j;
              } else if (j >= 0 && /\w/.test(text[j])) {
                while (j >= 0 && /\w/.test(text[j])) j--;
                _rStart = j + 1;
              }
            }
          }
          let _rEnd = _tStart;
          if (text[_tStart] === "[") {
            let k = _tStart + 1;
            while (k < text.length && text[k] !== "]" && text[k] !== "\n") k++;
            _rEnd = text[k] === "]" ? k + 1 : k;
          } else {
            let k = _tStart;
            while (k < text.length && /\w/.test(text[k])) k++;
            _rEnd = k;
          }
          const _rsp = model.getPositionAt(_rStart);
          const _rep = model.getPositionAt(_rEnd);
          const tableRange: IRange =
            _rStart === _tStart && _rEnd === _tStart
              ? range
              : {
                  startLineNumber: _rsp.lineNumber,
                  startColumn: _rsp.column,
                  endLineNumber: _rep.lineNumber,
                  endColumn: _rep.column,
                };

          const Kind = monacoInstance.languages.CompletionItemKind;
          const snippetRules = monacoInstance.languages.CompletionItemInsertTextRule.InsertAsSnippet;
          const suggestions: languages.CompletionItem[] = [];

          const pushColumn = (col: ColumnInfo, table: SchemaTable, prefix = "", sortBoost = "00") => {
            const nullable = col.isNullable ? "NULL" : "NOT NULL";
            const fk = col.foreignKey
              ? ` · FK → ${col.foreignKey.targetSchema}.${col.foreignKey.targetTable}.${col.foreignKey.targetColumn}`
              : "";
            suggestions.push({
              label: prefix ? `${prefix}${col.name}` : col.name,
              kind: Kind.Field,
              insertText: `[${col.name}]`,
              detail: `${col.dataType}${col.maxLength ? `(${col.maxLength})` : ""} · ${nullable}${fk} · ${table.schema}.${table.name}`,
              filterText: (prefix + col.name).toLowerCase(),
              sortText: `${sortBoost}${col.name}`,
              range,
            });
          };

          const pushTable = (table: SchemaTable, sortBoost = "10") => {
            suggestions.push({
              label: `${table.schema}.${table.name}`,
              kind: Kind.Class,
              insertText: `[${table.schema}].[${table.name}]`,
              detail: `Table · ${table.columns.length} columns`,
              filterText: `[${table.schema}].[${table.name}] ${table.name}`.toLowerCase(),
              sortText: `${sortBoost}${table.name}`,
              range: tableRange,
            });
          };

          const pushProcedure = (sp: SchemaRoutine, sortBoost = "10") => {
            suggestions.push({
              label: `${sp.schema}.${sp.name}`,
              kind: Kind.Module,
              insertText: `[${sp.schema}].[${sp.name}]`,
              detail: `Stored Procedure${sp.parameters?.length ? ` · ${sp.parameters.length} params` : ""}`,
              filterText: `${sp.schema}.${sp.name} ${sp.name}`.toLowerCase(),
              sortText: `${sortBoost}${sp.name}`,
              range,
            });
          };

          const pushKeyword = (kw: string, sortBoost = "50") => {
            suggestions.push({
              label: kw,
              kind: Kind.Keyword,
              insertText: kw,
              sortText: `${sortBoost}${kw}`,
              range,
            });
          };

          // Dot-qualified context: show only what's relevant.
          if (ctx.dotQualifier) {
            const res = resolveQualifier(ctx.dotQualifier, ctx.fromTables, index);
            if (res?.kind === "table") {
              for (const col of res.table.columns) pushColumn(col, res.table);
              return { suggestions };
            }
            if (res?.kind === "schema") {
              for (const t of index.allTables) {
                if (t.schema.toLowerCase() === res.schema) pushTable(t, "00");
              }
              return { suggestions };
            }
            return { suggestions: [] };
          }

          switch (ctx.clause) {
            case "insert_columns": {
              if (ctx.insertTable) {
                const excluded = new Set(ctx.insertedColumns ?? []);
                for (const col of ctx.insertTable.columns) {
                  if (!excluded.has(col.name.toLowerCase())) {
                    pushColumn(col, ctx.insertTable, "", "00");
                  }
                }
              }
              break;
            }
            case "from":
            case "join":
            case "update":
            case "into":
              for (const t of index.allTables) pushTable(t);
              // "All columns" INSERT snippet when cursor is right after the table name.
              if (ctx.clause === "into") {
                const textBefore = model.getValueInRange({
                  startLineNumber: 1, startColumn: 1,
                  endLineNumber: position.lineNumber, endColumn: position.column,
                });
                const intoMatch = /INSERT\s+INTO\s+(?:\[?\w+\]?\.\s*)?\[?(\w+)\]?\s*$/i.exec(textBefore);
                if (intoMatch) {
                  const tbl = index.tablesByKey.get(intoMatch[1].toLowerCase());
                  if (tbl) {
                    const colList = tbl.columns.map(c => `[${c.name}]`).join(", ");
                    const valPlaceholders = tbl.columns.map((c, idx) => `\${${idx + 1}:${c.name}}`).join(", ");
                    suggestions.push({
                      label: `INSERT all columns — ${tbl.name}`,
                      kind: Kind.Snippet,
                      insertText: `(${colList})\nVALUES (${valPlaceholders})`,
                      insertTextRules: snippetRules,
                      detail: `Expand full column list + VALUES for ${tbl.schema}.${tbl.name}`,
                      filterText: `insert all columns ${tbl.name}`.toLowerCase(),
                      sortText: `00INSERT_ALL`,
                      range,
                    });
                  }
                }
              }
              // FK-aware JOIN snippets
              if (ctx.clause === "join" && ctx.fromTables.length > 0) {
                for (const ft of ctx.fromTables) {
                  if (!ft.known) continue;
                  const sourceAlias = ft.alias ?? ft.table.name;
                  for (const col of ft.table.columns) {
                    if (!col.foreignKey) continue;
                    const fk = col.foreignKey;
                    const targetAlias = fk.targetTable[0]?.toLowerCase() ?? "t";
                    const label = `JOIN ${fk.targetSchema}.${fk.targetTable} ${targetAlias} ON ${targetAlias}.${fk.targetColumn} = ${sourceAlias}.${col.name}`;
                    suggestions.push({
                      label,
                      kind: Kind.Snippet,
                      insertText:
                        `[${fk.targetSchema}].[${fk.targetTable}] \${1:${targetAlias}} ON \${1:${targetAlias}}.[${fk.targetColumn}] = ${sourceAlias}.[${col.name}]`,
                      insertTextRules: snippetRules,
                      detail: `Foreign key join from ${ft.table.schema}.${ft.table.name}.${col.name}`,
                      filterText: `join ${fk.targetTable}`.toLowerCase(),
                      sortText: `00${label}`,
                      range,
                    });
                  }
                }
              }
              break;
            case "exec":
              for (const sp of index.allProcedures) pushProcedure(sp);
              break;
            case "select":
            case "where":
            case "on":
            case "groupby":
            case "orderby":
            case "having":
            case "set": {
              // In-scope columns first.
              const ambiguous = new Map<string, number>();
              for (const ft of ctx.fromTables) {
                if (!ft.known) continue;
                for (const c of ft.table.columns) {
                  const key = c.name.toLowerCase();
                  ambiguous.set(key, (ambiguous.get(key) ?? 0) + 1);
                }
              }
              for (const ft of ctx.fromTables) {
                if (!ft.known) continue;
                const qualifier = ft.alias ?? ft.table.name;
                for (const c of ft.table.columns) {
                  const prefix = (ambiguous.get(c.name.toLowerCase()) ?? 0) > 1 ? `${qualifier}.` : "";
                  pushColumn(c, ft.table, prefix, "00");
                }
              }
              // Aliases themselves as completions (for `o.` typing pattern).
              for (const ft of ctx.fromTables) {
                if (!ft.known || !ft.alias) continue;
                suggestions.push({
                  label: ft.alias,
                  kind: Kind.Variable,
                  insertText: ft.alias,
                  detail: `Alias of ${ft.table.schema}.${ft.table.name}`,
                  sortText: `01${ft.alias}`,
                  range,
                });
              }
              for (const kw of CLAUSE_KEYWORDS) pushKeyword(kw, "50");
              break;
            }
            default: {
              for (const kw of TOP_LEVEL_KEYWORDS) pushKeyword(kw, "10");
              break;
            }
          }

          return { suggestions };
        },
      });

      monacoInstance.languages.registerSignatureHelpProvider("sql", {
        signatureHelpTriggerCharacters: ["(", ","],
        signatureHelpRetriggerCharacters: [","],
        provideSignatureHelp: (model, position) => {
          const index = schemaIndexRef.current;
          if (!index) return null;
          const offset = model.getOffsetAt(position);
          const ctx = analyzeQueryAt(model.getValue(), offset, index);
          if (!ctx.execProcedureKey) return null;
          const sp = index.proceduresByKey.get(ctx.execProcedureKey);
          if (!sp || !sp.parameters || sp.parameters.length === 0) return null;

          const paramLabels = sp.parameters.map((p) => {
            const len = p.maxLength && p.maxLength > 0 ? `(${p.maxLength})` : "";
            const out = p.isOutput ? " OUTPUT" : "";
            const def = p.hasDefault ? " = default" : "";
            return `${p.name} ${p.dataType}${len}${out}${def}`;
          });
          const label = `${sp.schema}.${sp.name}(${paramLabels.join(", ")})`;

          return {
            value: {
              signatures: [
                {
                  label,
                  parameters: paramLabels.map((p) => ({ label: p })),
                },
              ],
              activeSignature: 0,
              activeParameter: Math.min(ctx.execArgIndex ?? 0, sp.parameters.length - 1),
            },
            dispose: () => {},
          };
        },
      });

    },
    []
  );

  function handleEditorDidMount(
    editorInstance: editor.IStandaloneCodeEditor,
    monacoInstance: typeof import("monaco-editor")
  ) {
    editorRef.current = editorInstance;
    monacoRef.current = monacoInstance;
    registerProviders(monacoInstance);

    ensureMonacoThemeLoaded(monacoInstance, monacoThemeId).then(() => {
      monacoInstance.editor.setTheme(monacoThemeId);
    });

    const initialLineCount = editorInstance.getModel()?.getLineCount() ?? 1;
    editorInstance.revealLine(initialLineCount);

    // Decorate known table names and navigate on Ctrl+Click
    const tableDecorations = editorInstance.createDecorationsCollection([]);
    tableDecorationsRef.current = tableDecorations;

    function updateTableDecorations() {
      const index = schemaIndexRef.current;
      const model = editorInstance.getModel();
      // Table links are found by tokenising SQL; there is no equivalent for shell syntax yet.
      if (isMongoRef.current || !index || !model) { tableDecorations.clear(); return; }
      tableDecorations.set(
        extractTableNameTokens(model.getValue(), index).map(({ token }) => ({
          range: {
            startLineNumber: model.getPositionAt(token.start).lineNumber,
            startColumn: model.getPositionAt(token.start).column,
            endLineNumber: model.getPositionAt(token.end).lineNumber,
            endColumn: model.getPositionAt(token.end).column,
          },
          options: { inlineClassName: "sql-table-link" },
        }))
      );
    }

    updateTableDecorationsRef.current = updateTableDecorations;
    updateTableDecorations();

    editorInstance.onMouseDown((e) => {
      if (!e.event.ctrlKey || isMongoRef.current) return;
      const pos = e.target.position;
      const index = schemaIndexRef.current;
      const model = editorInstance.getModel();
      if (!pos || !index || !model) return;
      const offset = model.getOffsetAt(pos);
      const hit = extractTableNameTokens(model.getValue(), index)
        .find(({ token }) => offset >= token.start && offset < token.end);
      if (!hit) return;
      const table = index.tablesByKey.get(hit.tableKey)!;
      router.push(`/dashboard/tables/${encodeURIComponent(`${table.schema}.${table.name}`)}?tab=schema`);
    });

    // Debounced diagnostics on every content change.
    const model = editorInstance.getModel();
    if (model) {
      contentListenerRef.current = model.onDidChangeContent((e) => {
        scheduleDiagnostics();
        updateTableDecorations();
        // When ( is typed (possibly auto-closed to ()), Monaco suppresses the suggest
        // widget for bracket completion. Re-trigger it if we're in an INSERT column list.
        const hasOpenParen = e.changes.some((c) => c.text.startsWith("("));
        if (hasOpenParen && schemaIndexRef.current && !isMongoRef.current) {
          const pos = editorInstance.getPosition();
          if (pos) {
            const offset = model.getOffsetAt(pos);
            const ctx = analyzeQueryAt(model.getValue(), offset, schemaIndexRef.current);
            if (ctx.clause === "insert_columns") {
              setTimeout(() => editorInstance.trigger("", "editor.action.triggerSuggest", {}), 0);
            }
          }
        }
      });
      runDiagnostics();
    }

    // Track whether the user has an active text selection
    editorInstance.onDidChangeCursorSelection((e) => {
      const sel = e.selection;
      setHasSelection(
        !(sel.startLineNumber === sel.endLineNumber && sel.startColumn === sel.endColumn)
      );
    });

    // Ctrl+Enter to run (selected text if any, otherwise full query)
    editorInstance.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.Enter,
      () => runQueryRef.current()
    );

    // Ctrl+D to duplicate the current line (or each line of a multi-line selection)
    editorInstance.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyD,
      () => {
        const model = editorInstance.getModel();
        const sel = editorInstance.getSelection();
        if (!model || !sel) return;
        const startLine = sel.startLineNumber;
        const endLine = sel.endLineNumber;
        const eol = model.getEOL();
        const edits = [];
        for (let line = startLine; line <= endLine; line++) {
          const col = model.getLineMaxColumn(line);
          edits.push({
            range: new monacoInstance.Range(line, col, line, col),
            text: eol + model.getLineContent(line),
          });
        }
        editorInstance.executeEdits("duplicate-line", edits);
      }
    );

    // Alt+Shift+F to format
    editorInstance.addCommand(
      monacoInstance.KeyMod.Alt | monacoInstance.KeyMod.Shift | monacoInstance.KeyCode.KeyF,
      () => formatQuery()
    );

    // Ctrl+Wheel to zoom font size
    const domNode = editorInstance.getDomNode();
    if (domNode) {
      const wheelHandler = (e: WheelEvent) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const current = editorInstance.getOption(monacoInstance.editor.EditorOption.fontSize);
        const next = Math.min(maxFontSize, Math.max(minFontSize, current + (e.deltaY < 0 ? 1 : -1)));
        editorInstance.updateOptions({ fontSize: next });
        setFontSize(next);
      };
      wheelHandlerRef.current = wheelHandler;
      domNode.addEventListener("wheel", wheelHandler, { passive: false });
    }
  }

  function formatQuery() {
    const editorInstance = editorRef.current;
    if (!editorInstance) return;

    const model = editorInstance.getModel();
    const sel = editorInstance.getSelection();
    const hasActiveSelection = sel && model && !sel.isEmpty();

    const rawSql = hasActiveSelection
      ? model!.getValueInRange(sel!)
      : editorInstance.getValue();

    if (!rawSql.trim()) {
      toast.warning("Nothing to format");
      return;
    }

    let formatted: string;
    try {
      if (isMongo) {
        // Formatting rebuilds the text from the parsed statements, which do
        // not carry comments. Refuse rather than silently delete them.
        const parsed = parseScript(rawSql);
        if (parsed.hadComments) {
          toast.warning("Formatting would remove the comments in this query. Remove them first.");
          return;
        }
        formatted = printScript(parsed.statements);
      } else {
        if (!formatterDialect) throw new Error("No SQL dialect for this engine");
        formatted = formatSql(rawSql, {
          language: formatterDialect,
          tabWidth: 2,
          keywordCase: "upper",
          expressionWidth: 100,
          logicalOperatorNewline: "before",
          newlineBeforeSemicolon: false,
          linesBetweenQueries: 2,
        });
      }
    } catch (err) {
      // A shell syntax error says where the problem is; pass that on.
      toast.error(isMongo && err instanceof Error ? err.message : "Could not format the query");
      return;
    }

    editorInstance.pushUndoStop();
    if (hasActiveSelection) {
      editorInstance.executeEdits("format", [{ range: sel!, text: formatted }]);
    } else {
      const fullRange = model!.getFullModelRange();
      editorInstance.executeEdits("format", [{ range: fullRange, text: formatted }]);
      onSqlChange(formatted);
    }
    editorInstance.pushUndoStop();
    toast.success(hasActiveSelection ? "Selection formatted" : "Query formatted");
  }

  function splitSqlQueries(text: string): { text: string; startLine: number }[] {
    // Shell statements are split by the parser, which knows where each one ends.
    if (isMongo) return splitShellStatements(text);

    // GO is a SQL Server batch separator; Postgres and MySQL split on semicolons only.
    const goPattern = /^\s*GO\s*$/im;
    if (formatterDialect === "tsql" && goPattern.test(text)) {
      const results: { text: string; startLine: number }[] = [];
      const globalGo = /^\s*GO\s*$/gim;
      let lastEnd = 0;
      let lineOffset = 1;
      let match: RegExpExecArray | null;
      while ((match = globalGo.exec(text)) !== null) {
        const segment = text.slice(lastEnd, match.index).trim();
        if (segment) results.push({ text: segment, startLine: lineOffset });
        const consumed = text.slice(lastEnd, match.index + match[0].length);
        lineOffset += (consumed.match(/\n/g) ?? []).length;
        lastEnd = match.index + match[0].length;
      }
      const tail = text.slice(lastEnd).trim();
      if (tail) results.push({ text: tail, startLine: lineOffset });
      if (results.length > 1) return results;
    }

    // Split on semicolons, skipping those inside single-quoted strings and block comments
    const statements: { text: string; startLine: number }[] = [];
    let current = "";
    let inString = false;
    let inBlockComment = false;
    let currentLine = 1;
    let segmentStartLine = 1;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];

      if (ch === "\n") currentLine++;

      if (!inString && !inBlockComment && ch === "'") { inString = true; current += ch; continue; }
      if (inString && ch === "'" && next === "'") { current += "''"; i++; continue; }
      if (inString && ch === "'") { inString = false; current += ch; continue; }
      if (!inString && !inBlockComment && ch === "/" && next === "*") { inBlockComment = true; current += "/*"; i++; continue; }
      if (inBlockComment && ch === "*" && next === "/") { inBlockComment = false; current += "*/"; i++; continue; }

      if (!inString && !inBlockComment && ch === ";") {
        const trimmed = current.trim();
        if (trimmed) statements.push({ text: trimmed, startLine: segmentStartLine });
        current = "";
        segmentStartLine = currentLine + 1;
      } else {
        current += ch;
      }
    }
    const remaining = current.trim();
    if (remaining) statements.push({ text: remaining, startLine: segmentStartLine });
    return statements;
  }

  async function runQuery(queryText?: string) {
    let rawSql: string;
    let hasUserSelection = false;
    if (queryText !== undefined) {
      rawSql = queryText;
    } else {
      const editorInstance = editorRef.current;
      if (editorInstance) {
        const sel = editorInstance.getSelection();
        const model = editorInstance.getModel();
        if (sel && model && !sel.isEmpty()) {
          rawSql = model.getValueInRange(sel);
          hasUserSelection = true;
        } else {
          rawSql = editorInstance.getValue();
        }
      } else {
        rawSql = sql;
      }
    }
    if (!rawSql.trim()) {
      toast.warning(isMongo ? "Enter a query first" : "Enter a SQL query first");
      return;
    }

    // Show picker when there are multiple queries and the user hasn't selected text or a specific query
    if (!hasUserSelection && queryText === undefined) {
      const queries = splitSqlQueries(rawSql);
      if (queries.length > 1) {
        const cursorLine = editorRef.current?.getPosition()?.lineNumber ?? 1;
        let defaultIndex = 0;
        for (let i = queries.length - 1; i >= 0; i--) {
          if (queries[i].startLine <= cursorLine) { defaultIndex = i; break; }
        }
        setQueryPickerOptions(queries.map(q => q.text));
        setQueryPickerDefaultIndex(defaultIndex);
        setQueryPickerOpen(true);
        return;
      }
    }

    // Build SQL with optional wrappers (stats and/or plan)
    const prefixParts: string[] = [];
    const suffixParts: string[] = [];
    if (statsEnabled && capabilities.sessionStatistics) {
      prefixParts.push("SET STATISTICS IO ON;", "SET STATISTICS TIME ON;");
      suffixParts.unshift("SET STATISTICS IO OFF;", "SET STATISTICS TIME OFF;");
    }
    // Only SQL Server returns its plan inline with the results; other engines
    // are asked for one server-side via EXPLAIN.
    if (planMode === "actual" && capabilities.queryPlan === "showplan-xml") {
      prefixParts.push("SET STATISTICS XML ON;");
      suffixParts.unshift("SET STATISTICS XML OFF;");
    }
    // Estimated plan: server handles SET SHOWPLAN_XML ON/OFF as separate batches
    const sqlText =
      prefixParts.length > 0
        ? `${prefixParts.join("\n")}\n${rawSql}\n${suffixParts.join("\n")}`
        : rawSql;

    const controller = new AbortController();
    abortRef.current = controller;
    queryStartRef.current = Date.now();
    setElapsedMs(0);
    onRunningChange(true);
    onResultChange(null);

    try {
      const res = await fetch("/api/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: sqlText, planMode }),
        signal: controller.signal,
      });
      const data = await res.json();

      if (res.ok) {
        // Baseline selection for the compare diff:
        // - Pin active → keep the pinned baseline untouched.
        // - Compare on, no pin → auto-roll (promote prior successful result).
        // - Compare off → no baseline.
        let nextPrev: QueryResult | null = null;
        let nextPrevSql: string | null = null;
        if (compareEnabled) {
          if (baselinePinned && previousResult) {
            nextPrev = previousResult;
            nextPrevSql = previousSql;
          } else if (result && !result.error) {
            nextPrev = result;
            nextPrevSql = resultSql;
          }
        }
        onRunComplete(data, rawSql, nextPrev, nextPrevSql);
        onAppendLog({
          dbName: databaseName,
          sql: rawSql,
          timestamp: new Date(),
          rowCount: data.rowCount ?? 0,
          totalMs: data.durationMs,
          executionMs: data.executionMs ?? data.durationMs,
          fetchingMs: data.fetchingMs ?? 0,
        });
        if (data.truncated) {
          toast.info(
            isMongo
              ? // The read stops at the cap, so the total is not known.
                `Showing the first ${(data.rows?.length ?? 0).toLocaleString()} documents`
              : `Results truncated to 1,000 rows (total: ${data.rowCount})`
          );
        }
        if (compareEnabled && nextPrev) {
          onActiveResultTabChange("compare");
        } else if (data.planXml || data.planText) {
          onActiveResultTabChange(
            capabilities.queryPlan === "showplan-xml" ? "visualPlan" : "planText"
          );
        } else if (data.statistics?.length && capabilities.sessionStatistics) {
          onActiveResultTabChange("statistics");
        } else {
          onActiveResultTabChange("results");
        }
      } else {
        onResultChange({ ...data, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false });
        onAppendLog({
          dbName: databaseName,
          sql: rawSql,
          timestamp: new Date(),
          rowCount: 0,
          totalMs: data.durationMs ?? 0,
          executionMs: data.durationMs ?? 0,
          fetchingMs: 0,
          error: data.error,
        });
        toast.error(data.error ?? "Query failed");
        onActiveResultTabChange(
          data.statistics?.length && capabilities.sessionStatistics ? "statistics" : "results"
        );
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        // User cancelled — no toast needed
      } else {
        toast.error("Network error");
      }
    } finally {
      queryStartRef.current = null;
      abortRef.current = null;
      onRunningChange(false);
    }
  }

  // Keep the ref pointing to the latest runQuery so the Monaco command doesn't stale-close.
  runQueryRef.current = runQuery;

  function cancelQuery() {
    abortRef.current?.abort();
  }

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragState.current = { startY: e.clientY, startHeight: editorHeightPx };

    const onMove = (ev: MouseEvent) => {
      if (!dragState.current || !containerRef.current) return;
      const containerH = containerRef.current.clientHeight;
      const delta = ev.clientY - dragState.current.startY;
      const next = dragState.current.startHeight + delta;
      // Clamp: editor min 80px, leave at least 120px for results panel
      const min = 80;
      const max = containerH - 120;
      setEditorHeightPx(Math.max(min, Math.min(max, next)));
    };

    const onUp = () => {
      dragState.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  }, [editorHeightPx]);

  return (
    <div ref={containerRef} className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-4 py-1 border-b bg-zinc-50 dark:bg-zinc-900">
        {running ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={cancelQuery}
            className="h-7 w-7 p-0 hover:ring-1 hover:ring-border"
            title="Cancel query"
          >
            <X className="h-4 w-4 text-destructive" />
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => runQuery()}
            className="h-7 w-7 p-0 hover:ring-1 hover:ring-border"
            title={hasSelection ? "Run selected text (Ctrl+Enter)" : "Run query (Ctrl+Enter)"}
          >
            <Play className="h-4 w-4 text-green-500" />
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={formatQuery}
          className="h-7 w-7 p-0 hover:ring-1 hover:ring-border"
          title={isMongo ? "Format query (Alt+Shift+F)" : "Format SQL (Alt+Shift+F)"}
        >
          <WandSparkles className="h-3.5 w-3.5" />
        </Button>
        <div className="mx-2 h-4 w-px bg-border" />
        {capabilities.sessionStatistics && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onStatsEnabledChange(!statsEnabled)}
          className={`h-7 w-7 p-0 hover:ring-1 hover:ring-border ${statsEnabled ? "bg-accent text-accent-foreground" : ""}`}
          title={statsEnabled ? "Statistics IO/TIME ON — click to disable" : "Enable Statistics IO/TIME for every query"}
        >
          <BarChart2 className="h-3.5 w-3.5" />
        </Button>
        )}
        {capabilities.queryPlan !== false && (
          <PlanModeSelector planMode={planMode} onPlanModeChange={onPlanModeChange} />
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const next = !compareEnabled;
            onCompareEnabledChange(next);
            if (next && !statsEnabled && planMode === "off") {
              toast.info("Tip: enable Statistics and Query Plan for richer comparisons.");
            }
          }}
          className={`h-7 w-7 p-0 hover:ring-1 hover:ring-border ${compareEnabled ? "bg-accent text-accent-foreground" : ""}`}
          title={
            compareEnabled
              ? "Compare ON — diffs last two runs. Click to disable."
              : "Compare last two runs — tracks deltas in statistics and plan."
          }
        >
          <GitCompare className="h-3.5 w-3.5" />
        </Button>
        {compareEnabled && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!baselinePinned && (!result || !!result.error)}
            onClick={() => {
              if (baselinePinned) {
                onPinBaselineChange(false);
                toast.info("Baseline unpinned.");
              } else {
                if (!result || result.error) return;
                onPinBaselineChange(true);
                toast.success("Baseline pinned — future runs will compare against this query.");
              }
            }}
            className={`h-7 w-7 p-0 hover:ring-1 hover:ring-border ${baselinePinned ? "bg-accent text-accent-foreground" : ""}`}
            title={
              baselinePinned
                ? "Baseline pinned — click to unpin and resume auto-rolling compare."
                : !result || result.error
                ? "Run a query first to pin it as baseline."
                : "Pin this run as the sticky baseline for future compare diffs."
            }
          >
            {baselinePinned ? (
              <PinOff className="h-3.5 w-3.5" />
            ) : (
              <Pin className="h-3.5 w-3.5" />
            )}
          </Button>
        )}
        <div className="flex-1" />
        {(running || (result && !result.error)) && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Clock className="h-3.5 w-3.5" />
            <span className="tabular-nums inline-block min-w-[7rem]">
              {running
                ? formatDuration(elapsedMs)
                : `${formatDuration(result!.durationMs)} · ${result!.rowCount} rows`}
            </span>
          </span>
        )}
      </div>

      {/* Editor */}
      <div style={{ height: editorHeightPx, minHeight: 80, flexShrink: 0 }}>
        <MonacoEditor
          defaultLanguage={isMongo ? MONGO_LANGUAGE_ID : "sql"}
          // The language has to exist before the model is created, or Monaco
          // falls back to plain text.
          beforeMount={(monacoInstance) => {
            if (isMongo) registerMongoLanguage(monacoInstance);
          }}
          defaultValue={sql}
          onChange={(v) => onSqlChange(v ?? "")}
          onMount={handleEditorDidMount}
          theme={monacoThemeId}
          options={{
            minimap: { enabled: false },
            fontSize: editorFontSize,
            fontFamily: "var(--font-geist-mono), 'Cascadia Code', 'Fira Code', monospace",
            lineNumbers: "on",
            scrollBeyondLastLine: false,
            wordWrap: "on",
            automaticLayout: true,
            tabSize: 2,
            suggestOnTriggerCharacters: true,
            quickSuggestions: true,
          }}
        />
      </div>

      {/* Drag handle */}
      <div
        onMouseDown={handleDragStart}
        className="group relative flex items-center justify-center shrink-0 border-t border-b"
        style={{ height: 8, cursor: "row-resize" }}
        title="Drag to resize panels"
      >
        <div className="w-12 h-1 rounded-full bg-border group-hover:bg-zinc-400 dark:group-hover:bg-zinc-500 transition-colors" />
      </div>

      {/* Results / Statistics Tabs */}
      <Tabs value={activeResultTab} onValueChange={onActiveResultTabChange} className="flex flex-col min-h-0" style={{ flex: "1 1 0", overflow: "hidden" }}>
        <TabsList className="mx-3 mt-2 mb-1 w-fit h-8 shrink-0">
          <TabsTrigger value="log" className="text-xs px-3 h-6 gap-1.5">
            Log
            {logs.length > 0 && (
              <Badge variant="secondary" className="text-[10px] px-1 py-0 h-4 min-w-4">
                {logs.length}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="results" className="text-xs px-3 h-6">Results</TabsTrigger>
          {capabilities.sessionStatistics && (
            <TabsTrigger value="statistics" className="text-xs px-3 h-6 gap-1.5">
              Statistics
              {result?.statistics?.length ? (
                <Badge variant="secondary" className="text-[10px] px-1 py-0 h-4 min-w-4">
                  {result.statistics.length}
                </Badge>
              ) : null}
            </TabsTrigger>
          )}
          {capabilities.queryPlan === "showplan-xml" && (
            <TabsTrigger value="visualPlan" className="text-xs px-3 h-6 gap-1.5">
              Visual Plan
              {result?.planXml ? (
                <Badge variant="secondary" className="text-[10px] px-1 py-0 h-4 min-w-4">
                  <Network className="h-2.5 w-2.5" />
                </Badge>
              ) : null}
            </TabsTrigger>
          )}
          {capabilities.queryPlan !== false && (
            <TabsTrigger value="planText" className="text-xs px-3 h-6">
              Plan Text
            </TabsTrigger>
          )}
          {compareEnabled && (
            <TabsTrigger value="compare" className="text-xs px-3 h-6 gap-1.5">
              Compare
              {previousResult ? (
                <Badge variant="secondary" className="text-[10px] px-1 py-0 h-4 min-w-4">
                  <GitCompare className="h-2.5 w-2.5" />
                </Badge>
              ) : null}
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="log" className="flex-1 overflow-hidden min-h-0 mt-0 data-[state=inactive]:hidden">
          <QueryLogPanel logs={logs} onClear={onClearLogs} />
        </TabsContent>
        <TabsContent value="results" className="flex-1 overflow-auto min-h-0 mt-0 data-[state=inactive]:hidden">
          <ResultsTable result={result} loading={running} resultSql={resultSql} />
        </TabsContent>
        {capabilities.sessionStatistics && (
          <TabsContent value="statistics" className="flex-1 overflow-auto min-h-0 mt-0 data-[state=inactive]:hidden">
            <StatisticsPanel
              messages={result?.statistics ?? []}
              onEnable={statsEnabled ? undefined : () => onStatsEnabledChange(true)}
            />
          </TabsContent>
        )}
        {capabilities.queryPlan === "showplan-xml" && (
          <TabsContent value="visualPlan" className="flex-1 overflow-hidden min-h-0 mt-0 data-[state=inactive]:hidden">
            <QueryPlanVisualizer planXml={result?.planXml} />
          </TabsContent>
        )}
        {capabilities.queryPlan !== false && (
          <TabsContent value="planText" className="flex-1 overflow-hidden min-h-0 mt-0 data-[state=inactive]:hidden">
            {capabilities.queryPlan === "showplan-xml" ? (
              <QueryPlanText planXml={result?.planXml} />
            ) : result?.planText ? (
              <pre className="h-full overflow-auto p-3 text-xs font-mono whitespace-pre">
                {result.planText}
              </pre>
            ) : (
              <p className="p-3 text-xs text-muted-foreground">
                Run a query with the plan enabled to see its EXPLAIN output.
              </p>
            )}
          </TabsContent>
        )}
        {compareEnabled && (
          <TabsContent value="compare" className="flex-1 overflow-auto min-h-0 mt-0 data-[state=inactive]:hidden">
            <CompareView
              current={result}
              previous={previousResult}
              previousSql={previousSql}
              baselinePinned={baselinePinned}
              baselinePinnedAt={baselinePinnedAt}
              onUnpin={() => {
                onPinBaselineChange(false);
                toast.info("Baseline unpinned.");
              }}
            />
          </TabsContent>
        )}
      </Tabs>

      <QueryPickerModal
        open={queryPickerOpen}
        queries={queryPickerOptions}
        defaultIndex={queryPickerDefaultIndex}
        onSelect={(query) => runQuery(query)}
        onClose={() => setQueryPickerOpen(false)}
      />
    </div>
  );
}
