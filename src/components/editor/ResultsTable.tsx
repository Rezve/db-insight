"use client";

import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AlertCircle, Braces, ListTree, Loader2, Save, Table2, X } from "lucide-react";
import { useEngine } from "@/contexts/engine-context";
import { useResultView, type ResultViewMode } from "@/hooks/use-result-view";
import type { EjsonDocument } from "@/lib/ejson-view";
import DocumentViewer, { INITIAL_FOLD, type FoldState } from "./DocumentViewer";

const VIEW_MODES: { mode: ResultViewMode; label: string; icon: typeof Braces }[] = [
  { mode: "json", label: "JSON", icon: Braces },
  { mode: "tree", label: "Tree", icon: ListTree },
  { mode: "table", label: "Table", icon: Table2 },
];

interface Column {
  name: string;
  dataType: string;
}

interface ResultsTableProps {
  result: {
    columns: Column[];
    rows: Record<string, unknown>[];
    rowCount: number;
    durationMs: number;
    truncated: boolean;
    error?: string;
    lineNumber?: number;
    rowsAffected?: number[];
    /**
     * Sent by engines that address rows by an opaque key instead of a primary
     * key in a WHERE clause (MongoDB's `_id`). `rowKeys[i]` identifies `rows[i]`.
     */
    editTarget?: { table: string; rowKeys: string[]; readOnlyColumns: string[] };
    /** The unflattened documents, as canonical Extended JSON (MongoDB). */
    documents?: (EjsonDocument | null)[];
  } | null;
  loading: boolean;
  resultSql?: string | null;
  /** Extra classes for the JSON / tree view, e.g. a height limit. */
  viewerClassName?: string;
}

interface IndexColumn {
  name: string;
  isIncluded: boolean;
  keyOrdinal: number;
}

interface IndexInfo {
  isPrimaryKey: boolean;
  isUnique: boolean;
  isDisabled: boolean;
  columns: IndexColumn[];
}

function ColHeader({ col }: { col: Column }) {
  return (
    <Tooltip delayDuration={600}>
      <TooltipTrigger asChild>
        <th className="text-left px-3 py-2 font-medium text-xs text-muted-foreground whitespace-nowrap border-r last:border-r-0 cursor-default">
          {col.name}
        </th>
      </TooltipTrigger>
      <TooltipContent className="duration-150">
        <span>
          <b>{col.name}</b>
          {col.dataType !== "unknown" && <>: {col.dataType}</>}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function extractSingleTable(sql: string): string | null {
  if (/\b(JOIN|CROSS\s+APPLY|OUTER\s+APPLY)\b/i.test(sql)) return null;
  const m = sql.match(/\bFROM\s+(\[?\w+\]?\.\[?\w+\]?)/i);
  if (!m) return null;
  return m[1].replace(/[\[\]]/g, "");
}

function displayValue(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

export default function ResultsTable({
  result,
  loading,
  resultSql,
  viewerClassName,
}: ResultsTableProps) {
  const { capabilities } = useEngine();
  const isSql = capabilities.queryLanguage === "sql";
  const { mode, setMode } = useResultView();
  const editTarget = capabilities.inlineEdit ? result?.editTarget : undefined;
  // rowIdx -> colName -> new value
  const [edits, setEdits] = useState<Map<number, Map<string, string | null>>>(
    new Map(),
  );
  const [editingCell, setEditingCell] = useState<{
    row: number;
    col: string;
  } | null>(null);
  const [pkColumns, setPkColumns] = useState<string[]>([]);
  const [sourceTable, setSourceTable] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // local working copy of rows — updated after successful saves
  const [localRows, setLocalRows] = useState<Record<string, unknown>[]>([]);
  // unflattened counterpart of localRows, for the JSON and tree views
  const [localDocs, setLocalDocs] = useState<(EjsonDocument | null)[]>([]);
  const [fold, setFold] = useState<FoldState>(INITIAL_FOLD);
  // snapshot used to build WHERE clauses
  const originalRowsRef = useRef<Record<string, unknown>[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: localRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 33,
    overscan: 15,
  });

  useEffect(() => {
    setEdits(new Map());
    setEditingCell(null);
    setSaveError(null);
    // Working out the source table from the query text only works for SQL;
    // other engines say what is editable through `editTarget`.
    const table =
      isSql && capabilities.inlineEdit && resultSql ? extractSingleTable(resultSql) : null;
    setSourceTable(table);
    if (!table) {
      setPkColumns([]);
      return;
    }
    fetch(`/api/analysis/indexes?table=${encodeURIComponent(table)}`)
      .then((r) => r.json())
      .then((data: { indexes?: IndexInfo[] }) => {
        const pk =
          data.indexes?.find((i) => i.isPrimaryKey) ??
          data.indexes?.find((i) => i.isUnique && !i.isDisabled);
        setPkColumns(
          pk ? pk.columns.filter((c) => !c.isIncluded).map((c) => c.name) : [],
        );
      })
      .catch(() => setPkColumns([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultSql]);

  useEffect(() => {
    if (result?.rows) {
      originalRowsRef.current = result.rows;
      setLocalRows(result.rows);
      setLocalDocs(result.documents ?? []);
      setFold(INITIAL_FOLD);
      setEdits(new Map());
      setEditingCell(null);
      setSaveError(null);
    }
  }, [result]);

  function canEdit(row: Record<string, unknown>, rowIdx: number): boolean {
    if (editTarget) return editTarget.rowKeys[rowIdx] !== undefined;
    if (!sourceTable || pkColumns.length === 0) return false;
    return pkColumns.every((pk) => pk in row);
  }

  /** The row key itself is never editable. */
  function canEditColumn(colName: string): boolean {
    return !editTarget?.readOnlyColumns.includes(colName);
  }

  function commitEdit(
    rowIdx: number,
    colName: string,
    newVal: string,
    original: unknown,
  ) {
    setEditingCell(null);
    const originalStr = displayValue(original) ?? "";
    setEdits((prev) => {
      const next = new Map(prev);
      const rowMap = new Map(next.get(rowIdx) ?? []);
      if (newVal === originalStr) {
        rowMap.delete(colName);
      } else {
        rowMap.set(colName, newVal);
      }
      if (rowMap.size === 0) next.delete(rowIdx);
      else next.set(rowIdx, rowMap);
      return next;
    });
  }

  async function saveEdits() {
    const table = editTarget?.table ?? sourceTable;
    if (!table || edits.size === 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updates = Array.from(edits.entries()).map(([rowIdx, rowMap]) => {
        const set: Record<string, unknown> = {};
        for (const [col, val] of rowMap) set[col] = val;
        if (editTarget) return { key: editTarget.rowKeys[rowIdx], set };
        const originalRow = originalRowsRef.current[rowIdx] ?? {};
        const where: Record<string, unknown> = {};
        for (const pk of pkColumns) where[pk] = originalRow[pk];
        return { where, set };
      });

      const res = await fetch("/api/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ table, updates }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setSaveError(data.error ?? "Update failed");
      } else {
        // Patch localRows and originalRowsRef with the saved values so cells show correctly
        setLocalRows((prev) => {
          const next = [...prev];
          for (const [rowIdx, rowMap] of edits.entries()) {
            next[rowIdx] = { ...next[rowIdx], ...Object.fromEntries(rowMap) };
          }
          originalRowsRef.current = next;
          return next;
        });
        // The server reports what it stored, since it converts the edited text
        // to each field's type.
        const saved = data.saved as EjsonDocument[] | undefined;
        if (saved) {
          const rowIdxs = [...edits.keys()];
          setLocalDocs((prev) => {
            const next = [...prev];
            rowIdxs.forEach((rowIdx, i) => {
              const doc = next[rowIdx];
              if (doc) next[rowIdx] = { ...doc, ...saved[i] };
            });
            return next;
          });
        }
        setEdits(new Map());
      }
    } catch {
      setSaveError("Network error");
    } finally {
      setSaving(false);
    }
  }

  const totalChanges = Array.from(edits.values()).reduce(
    (s, m) => s + m.size,
    0,
  );

  if (loading) {
    return (
      <div className="p-4 space-y-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    );
  }

  if (!result) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm p-8">
        Run a query to see results
      </div>
    );
  }

  if (result.error) {
    return (
      <div className="p-4">
        <div className="flex items-start gap-2 text-destructive bg-destructive/10 rounded-lg p-3">
          <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <div className="space-y-1">
            <p className="text-sm font-medium">Query Error</p>
            <p className="text-sm font-mono">{result.error}</p>
            {result.lineNumber && (
              <p className="text-xs text-muted-foreground">
                Line {result.lineNumber}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (result.rows.length === 0) {
    if (result.columns.length > 0) {
      return (
        <div className="overflow-auto h-full">
          <TooltipProvider skipDelayDuration={0}>
            <table className="min-w-full text-sm border-collapse">
              <thead className="sticky top-0 bg-zinc-50 dark:bg-zinc-900 border-b">
                <tr>
                  {result.columns.map((col) => (
                    <ColHeader key={col.name} col={col} />
                  ))}
                </tr>
              </thead>
              <tbody />
            </table>
          </TooltipProvider>
          <div className="flex items-center justify-center p-6 text-muted-foreground text-sm">
            No rows returned
          </div>
        </div>
      );
    }
    const affected = result.rowsAffected?.reduce((a, b) => a + b, 0) ?? 0;
    const message =
      affected > 0
        ? `${affected} row${affected === 1 ? "" : "s"} affected`
        : "Query executed successfully";
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm p-8">
        {message}
      </div>
    );
  }

  const hasDocuments = !!result.documents?.length;
  const viewMode = hasDocuments ? mode : "table";

  return (
    <div className="overflow-auto h-full flex flex-col">
      {hasDocuments && (
        <div className="px-3 py-1 border-b flex items-center gap-2 flex-shrink-0">
          <div role="group" aria-label="Result view" className="flex rounded-md border p-0.5">
            {VIEW_MODES.map(({ mode: m, label, icon: Icon }) => (
              <button
                key={m}
                type="button"
                aria-pressed={viewMode === m}
                onClick={() => setMode(m)}
                className={`flex h-5 items-center gap-1 rounded px-2 text-xs transition-colors ${
                  viewMode === m
                    ? "bg-accent text-accent-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="h-3 w-3" />
                {label}
              </button>
            ))}
          </div>
          {viewMode !== "table" && (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                onClick={() => setFold({ depth: Infinity, overrides: new Map() })}
              >
                Expand all
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                onClick={() => setFold({ depth: 0, overrides: new Map() })}
              >
                Collapse all
              </Button>
            </>
          )}
        </div>
      )}
      {edits.size > 0 && (
        <div className="px-4 py-1.5 bg-blue-50 dark:bg-blue-900/20 border-b flex items-center gap-3 text-xs flex-shrink-0">
          <span className="text-blue-700 dark:text-blue-300">
            {totalChanges} change{totalChanges !== 1 ? "s" : ""} in {edits.size}{" "}
            row{edits.size !== 1 ? "s" : ""}
          </span>
          <Button
            size="sm"
            className="h-6 px-2 text-xs gap-1"
            onClick={saveEdits}
            disabled={saving}
          >
            {saving ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Save className="h-3 w-3" />
            )}
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs gap-1"
            onClick={() => {
              setEdits(new Map());
              setSaveError(null);
            }}
            disabled={saving}
          >
            <X className="h-3 w-3" />
            Discard
          </Button>
          {saveError && <span className="text-destructive">{saveError}</span>}
        </div>
      )}
      {result.truncated && (
        <div className="px-4 py-1.5 bg-yellow-50 dark:bg-yellow-900/20 border-b text-xs text-yellow-700 dark:text-yellow-400 flex-shrink-0">
          {isSql
            ? `Results limited to 1,000 rows. Total rows affected: ${result.rowCount}`
            : // The read stops at the limit, so the full count is not known.
              `Showing the first ${result.rows.length.toLocaleString()} documents. Add a filter or .limit() to narrow the result.`}
        </div>
      )}
      {viewMode !== "table" && (
        <DocumentViewer
          key={viewMode}
          documents={localDocs}
          mode={viewMode}
          fold={fold}
          onFoldChange={setFold}
          className={viewerClassName}
        />
      )}
      <div ref={scrollRef} className={viewMode === "table" ? "overflow-auto flex-1" : "hidden"}>
        <TooltipProvider skipDelayDuration={0}>
          <table className="min-w-full text-sm border-collapse">
            <thead className="sticky top-0 bg-zinc-50 dark:bg-zinc-900 border-b">
              <tr>
                {result.columns.map((col) => (
                  <ColHeader key={col.name} col={col} />
                ))}
              </tr>
            </thead>
            <tbody>
              {(() => {
                const virtualItems = rowVirtualizer.getVirtualItems();
                const totalSize = rowVirtualizer.getTotalSize();
                const paddingTop = virtualItems[0]?.start ?? 0;
                const paddingBottom = totalSize - (virtualItems.at(-1)?.end ?? 0);
                return (
                  <>
                    {paddingTop > 0 && <tr><td style={{ height: paddingTop }} /></tr>}
                    {virtualItems.map((vRow) => {
                      const rowIdx = vRow.index;
                      const row = localRows[rowIdx];
                      const rowEditable = canEdit(row, rowIdx);
                      return (
                        <tr
                          key={rowIdx}
                          className="border-b hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors"
                        >
                          {result.columns.map((col) => {
                            const editable = rowEditable && canEditColumn(col.name);
                            const original = row[col.name];
                            const display = displayValue(original);
                            const pendingVal = edits.get(rowIdx)?.get(col.name);
                            const hasPendingEdit = pendingVal !== undefined;
                            const isEditing =
                              editingCell?.row === rowIdx &&
                              editingCell?.col === col.name;
                            const tooltipValue = hasPendingEdit
                              ? pendingVal !== undefined ? String(pendingVal) : null
                              : display;
                            return (
                              <td
                                key={col.name}
                                className={[
                                  "px-3 py-1.5 font-mono text-xs border-r last:border-r-0 max-w-[300px]",
                                  hasPendingEdit ? "bg-yellow-50 dark:bg-yellow-900/20" : "",
                                  editable && !isEditing ? "cursor-text" : "",
                                ].join(" ")}
                                onDoubleClick={() => {
                                  if (editable) setEditingCell({ row: rowIdx, col: col.name });
                                }}
                              >
                                {isEditing ? (
                                  <input
                                    autoFocus
                                    defaultValue={hasPendingEdit ? (pendingVal ?? "") : (display ?? "")}
                                    className="w-full min-w-[80px] bg-white dark:bg-zinc-800 border border-blue-400 rounded px-1 outline-none font-mono text-xs"
                                    onFocus={(e) => e.target.select()}
                                    onBlur={(e) => commitEdit(rowIdx, col.name, e.target.value, original)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") e.currentTarget.blur();
                                      if (e.key === "Escape") setEditingCell(null);
                                    }}
                                  />
                                ) : tooltipValue !== null ? (
                                  <span className="truncate block">{tooltipValue}</span>
                                ) : (
                                  <span className="text-muted-foreground italic">NULL</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {paddingBottom > 0 && <tr><td style={{ height: paddingBottom }} /></tr>}
                  </>
                );
              })()}
            </tbody>
          </table>
        </TooltipProvider>
      </div>
    </div>
  );
}
