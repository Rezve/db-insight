"use client";

import { useEffect, useState } from "react";
import { useSessionCacheContext } from "@/contexts/session-cache-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Check, Copy, TableIcon, Code2 } from "lucide-react";
import type { TableColumnDetail, IndexInfo, ExtendedColumnDetail } from "@/types/analysis";
import { highlightDDL } from "@/lib/highlight-ddl";
import { useEngine } from "@/contexts/engine-context";
import { splitTableRef } from "@/lib/table-ref";
import { useFocusParam, FOCUS_FLASH_CLASS } from "@/hooks/use-focus-param";
import { cn } from "@/lib/utils";

interface TableSchemaProps {
  tableName: string;
}

/** Whole percentages, except just below 100 where rounding up would mislead. */
function formatFrequency(pct: number): string {
  if (pct >= 100) return "100";
  if (pct > 99) return pct.toFixed(1);
  if (pct < 1 && pct > 0) return "<1";
  return String(Math.round(pct));
}


export default function TableSchema({ tableName }: TableSchemaProps) {
  const { ddl, defaultSchema, capabilities } = useEngine();
  const [sampleSize, setSampleSize] = useState<number | null>(null);
  const inferred = capabilities.inferredSchema;
  const { enabled, cache, refreshCount } = useSessionCacheContext();
  const [columns, setColumns] = useState<TableColumnDetail[]>([]);
  const [indexes, setIndexes] = useState<IndexInfo[]>([]);
  const [extended, setExtended] = useState<Map<string, ExtendedColumnDetail>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"table" | "sql">("table");
  const [copied, setCopied] = useState(false);

  const [schemaName, tableOnly] = splitTableRef(tableName, defaultSchema);

  const colKey = `columns:${tableName}`;
  const idxKey = `indexes:${tableName}`;
  const extKey = `ext:${tableName}`;

  useEffect(() => {
    setLoading(true);
    setError(null);

    if (enabled) {
      const cachedCols = cache.current.get(colKey) as
        | { columns: TableColumnDetail[]; sampleSize?: number }
        | undefined;
      const cachedIdx = cache.current.get(idxKey) as { indexes: IndexInfo[] } | undefined;
      const cachedExt = cache.current.get(extKey) as { columnDetails: ExtendedColumnDetail[] } | undefined;
      if (cachedCols !== undefined && cachedIdx !== undefined && cachedExt !== undefined) {
        setColumns(cachedCols.columns ?? []);
        setSampleSize(cachedCols.sampleSize ?? null);
        setIndexes(cachedIdx.indexes ?? []);
        setExtended(new Map((cachedExt.columnDetails ?? []).map((e) => [e.columnName, e])));
        setLoading(false);
        return;
      }
    }

    Promise.all([
      fetch(`/api/analysis/columns?table=${encodeURIComponent(tableName)}`).then((r) => r.json()),
      fetch(`/api/analysis/indexes?table=${encodeURIComponent(tableName)}`).then((r) => r.json()),
      fetch(`/api/schema/column-details?table=${encodeURIComponent(tableName)}`).then((r) => r.json()),
    ])
      .then(([colData, idxData, extData]) => {
        if (colData.error) setError(colData.error);
        else {
          if (enabled) cache.current.set(colKey, colData);
          setColumns(colData.columns ?? []);
          setSampleSize(colData.sampleSize ?? null);
        }
        if (!idxData.error) {
          if (enabled) cache.current.set(idxKey, idxData);
          setIndexes(idxData.indexes ?? []);
        }
        if (!extData.error) {
          if (enabled) cache.current.set(extKey, extData);
          setExtended(new Map((extData.columnDetails ?? []).map((e: ExtendedColumnDetail) => [e.columnName, e])));
        }
      })
      .catch(() => setError("Failed to load column schema"))
      .finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableName, enabled, refreshCount]);

  const focusedColumn = useFocusParam("column", !loading && view === "table");

  function buildFullDDL() {
    const parts = [ddl.createTable(schemaName, tableOnly, columns, extended)];
    const indexDDL = ddl.indexes(schemaName, tableOnly, indexes);
    if (indexDDL) parts.push(indexDDL);
    return parts.join("\n\n");
  }

  function handleCopy() {
    navigator.clipboard.writeText(buildFullDDL()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  if (loading) return <Skeleton className="h-64 w-full" />;
  if (error) return <p className="text-destructive text-sm">{error}</p>;

  const ddlText = view === "sql" ? buildFullDDL() : "";

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="py-2 px-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm">
            {inferred ? "Fields" : "Columns"} ({columns.length})
            {inferred && (
              <span className="ml-2 font-normal text-muted-foreground">
                inferred from {sampleSize != null ? sampleSize.toLocaleString() : "a sample of"}{" "}
                sampled documents — other documents may have different fields
              </span>
            )}
          </CardTitle>
          {capabilities.ddlPreview && (
          <div className="flex items-center gap-1">
            <Button
              variant={view === "table" ? "secondary" : "ghost"}
              size="sm"
              className="h-7 px-2 text-xs gap-1"
              onClick={() => setView("table")}
            >
              <TableIcon className="h-3 w-3" />
              Table
            </Button>
            <Button
              variant={view === "sql" ? "secondary" : "ghost"}
              size="sm"
              className="h-7 px-2 text-xs gap-1"
              onClick={() => setView("sql")}
            >
              <Code2 className="h-3 w-3" />
              SQL
            </Button>
          </div>
          )}
        </div>
      </CardHeader>
      {view === "table" ? (
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8 text-center">#</TableHead>
                <TableHead>{inferred ? "Field" : "Column"}</TableHead>
                <TableHead>{inferred ? "Types seen" : "Type"}</TableHead>
                <TableHead>{inferred ? "Present in" : "Nullable"}</TableHead>
                {!inferred && <TableHead>Default</TableHead>}
                <TableHead>Properties</TableHead>
                {capabilities.foreignKeys && <TableHead>References</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {columns.map((col) => {
                const ext = extended.get(col.columnName);
                return (
                  <TableRow
                    key={col.columnName}
                    data-focus-key={col.columnName}
                    className={cn(focusedColumn === col.columnName && FOCUS_FLASH_CLASS)}
                  >
                    <TableCell className="text-center text-xs tabular-nums text-muted-foreground">
                      {col.ordinal}
                    </TableCell>
                    <TableCell className="font-mono text-xs font-medium">
                      {col.columnName}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {ddl.formatDataType(col)}
                    </TableCell>
                    <TableCell className="text-xs">
                      {inferred ? (
                        <span className="tabular-nums text-muted-foreground">
                          {col.frequency != null ? `${formatFrequency(col.frequency)}%` : "—"}
                        </span>
                      ) : col.isNullable ? (
                        <span className="text-muted-foreground">NULL</span>
                      ) : (
                        <span className="font-medium">NOT NULL</span>
                      )}
                    </TableCell>
                    {!inferred && (
                    <TableCell className="font-mono text-xs text-muted-foreground max-w-[160px] truncate">
                      {ext?.isComputed ? (
                        <span title={ext.computedDefinition ?? undefined}>
                          {ext.computedDefinition}
                          {ext.isPersisted ? " (PERSISTED)" : ""}
                        </span>
                      ) : (
                        col.columnDefault ?? <span className="text-muted-foreground/50">—</span>
                      )}
                    </TableCell>
                    )}
                    <TableCell>
                      <div className="flex gap-1 flex-wrap">
                        {col.isPrimaryKey && (
                          <Badge className="text-[10px]">PK</Badge>
                        )}
                        {col.fkTable && (
                          <Badge variant="secondary" className="text-[10px]">FK</Badge>
                        )}
                        {col.isIdentity && (
                          <Badge variant="outline" className="text-[10px]">Identity</Badge>
                        )}
                        {ext?.isComputed && (
                          <Badge variant="secondary" className="text-[10px]">Computed</Badge>
                        )}
                      </div>
                    </TableCell>
                    {capabilities.foreignKeys && (
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {col.fkTable ? (
                        <span>
                          {col.fkSchema}.{col.fkTable}
                          <span className="text-muted-foreground/60"> ({col.fkColumn})</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground/50">—</span>
                      )}
                    </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      ) : (
        <CardContent className="p-0">
          <div className="relative">
            <pre
              className="p-3 bg-zinc-900 rounded-b text-xs font-mono overflow-auto whitespace-pre"
              // Safe: ddlText is generated by the driver DDL builders, not from user input.
              // highlightDDL escapes &, <, > before injecting HTML.
              dangerouslySetInnerHTML={{ __html: highlightDDL(ddlText) }}
            />
            <Button
              size="sm"
              variant="secondary"
              className="absolute top-2 right-2 h-7 px-2 text-xs gap-1"
              onClick={handleCopy}
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied ? "Copied!" : "Copy"}
            </Button>
          </div>
        </CardContent>
      )}
    </Card>
  );
}
