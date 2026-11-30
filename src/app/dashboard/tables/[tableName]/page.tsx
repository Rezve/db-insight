"use client";

import { use, useState, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import SampleSizeSelector from "@/components/analysis/SampleSizeSelector";
import RowCountCard from "@/components/analysis/RowCountCard";
import ColumnDistribution from "@/components/analysis/ColumnDistribution";
import IndexList from "@/components/analysis/IndexList";
import IndexUsageStats from "@/components/analysis/IndexUsageStats";
import MissingIndexes from "@/components/analysis/MissingIndexes";
import TableSizeCard from "@/components/analysis/TableSizeCard";
import TableSchema from "@/components/analysis/TableSchema";
import TableDataTab from "@/components/analysis/TableDataTab";
import TableModifier from "@/components/analysis/TableModifier";
import type { SampleSize } from "@/types/analysis";
import { useEngine } from "@/contexts/engine-context";
import { splitTableRef } from "@/lib/table-ref";

const FULL_SCAN_WARN_THRESHOLD = 500_000;

interface PageProps {
  params: Promise<{ tableName: string }>;
}

export default function TableAnalysisPage({ params }: PageProps) {
  const { capabilities, defaultSchema, engineLabel } = useEngine();
  const { tableName: encodedTableName } = use(params);
  const tableName = decodeURIComponent(encodedTableName);
  const searchParams = useSearchParams();
  const defaultTab = searchParams.get("tab") ?? "overview";

  const [activeTab, setActiveTab] = useState(defaultTab);

  // Follow `?tab=` when it changes on this same page (e.g. the global search
  // jumping from a column to an index of the table already open).
  const [prevTabParam, setPrevTabParam] = useState(defaultTab);
  if (defaultTab !== prevTabParam) {
    setPrevTabParam(defaultTab);
    setActiveTab(defaultTab);
  }
  const [sampleSize, setSampleSize] = useState<SampleSize>("small");
  const [pendingSampleSize, setPendingSampleSize] = useState<SampleSize | null>(null);
  const [rowCount, setRowCount] = useState<number | null>(null);
  const [showWarning, setShowWarning] = useState(false);

  const handleRowCount = useCallback((count: number) => {
    setRowCount(count);
  }, []);

  function handleSampleSizeChange(next: SampleSize) {
    if (next === "full" && rowCount !== null && rowCount > FULL_SCAN_WARN_THRESHOLD) {
      setPendingSampleSize("full");
      setShowWarning(true);
    } else {
      setSampleSize(next);
    }
  }

  function confirmFullScan() {
    if (pendingSampleSize) setSampleSize(pendingSampleSize);
    setShowWarning(false);
    setPendingSampleSize(null);
  }

  const [schema, name] = splitTableRef(tableName, defaultSchema);

  // The modify tab only exists when the engine has something to modify.
  const showModify =
    capabilities.columnDdl || capabilities.indexManagement || capabilities.foreignKeys;

  return (
    <div className="p-6 space-y-4">
      {/* Header */}
      <div>
        <Link
          href="/dashboard?tab=tables"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-2"
        >
          <ArrowLeft className="h-4 w-4" />
          Overview
        </Link>
        <h1 className="text-2xl font-bold tracking-tight font-mono">{name}</h1>
        <p className="text-sm text-muted-foreground">
          {capabilities.schemas ? "Schema" : "Database"}:{" "}
          <span className="font-mono">{schema}</span>
        </p>
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="schema">Schema</TabsTrigger>
            <TabsTrigger value="data">Data</TabsTrigger>
            {capabilities.columnDistribution && (
              <TabsTrigger value="distribution">Distribution</TabsTrigger>
            )}
            <TabsTrigger value="indexes">Indexes</TabsTrigger>
            {capabilities.missingIndexAdvisor && (
              <TabsTrigger value="missing">Missing Indexes</TabsTrigger>
            )}
            {showModify && (
              <TabsTrigger value="modify">
                {capabilities.columnDdl ? "Alter Table" : "Manage Indexes"}
              </TabsTrigger>
            )}
          </TabsList>
          {activeTab === "distribution" && (
            <SampleSizeSelector value={sampleSize} onChange={handleSampleSizeChange} />
          )}
        </div>

        <TabsContent value="overview" className="space-y-4">
          <div className="flex flex-wrap gap-4">
            <RowCountCard tableName={tableName} onRowCount={handleRowCount} />
            <TableSizeCard tableName={tableName} />
          </div>
          <div className="text-sm text-muted-foreground max-w-prose space-y-2">
            <p>
              Select <strong>Distribution</strong> to see column data distribution charts
              {capabilities.missingIndexAdvisor ? (
                <>
                  , <strong>Indexes</strong> to view current indexes and their usage, or{" "}
                  <strong>Missing Indexes</strong> to see {engineLabel}&apos;s suggestions for new
                  indexes.
                </>
              ) : (
                <>
                  {" "}or <strong>Indexes</strong> to view current indexes and their usage.
                </>
              )}
            </p>
            <p>
              Use the sample size selector to control how much data is scanned. Small (1,000 rows)
              is fastest; Full scans the entire table.
            </p>
          </div>
        </TabsContent>

        <TabsContent value="schema">
          <TableSchema tableName={tableName} />
        </TabsContent>

        <TabsContent value="data">
          <TableDataTab tableName={tableName} />
        </TabsContent>

        {capabilities.columnDistribution && (
          <TabsContent value="distribution">
            <ColumnDistribution tableName={tableName} sampleSize={sampleSize} />
          </TabsContent>
        )}

        <TabsContent value="indexes" className="space-y-4">
          <IndexList tableName={tableName} />
          {capabilities.indexUsageStats && <IndexUsageStats tableName={tableName} />}
        </TabsContent>

        {capabilities.missingIndexAdvisor && (
          <TabsContent value="missing">
            <MissingIndexes tableName={tableName} />
          </TabsContent>
        )}

        {showModify && (
          <TabsContent value="modify">
            <TableModifier tableName={tableName} />
          </TabsContent>
        )}
      </Tabs>

      {/* Full scan warning dialog */}
      <Dialog open={showWarning} onOpenChange={setShowWarning}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Full Table Scan Warning</DialogTitle>
            <DialogDescription>
              This table has approximately{" "}
              <strong>{rowCount?.toLocaleString()}</strong> rows. A full scan may take a long time
              and consume significant server I/O. Are you sure you want to continue?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowWarning(false);
                setPendingSampleSize(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmFullScan}>
              Proceed with full scan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
