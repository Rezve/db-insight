import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { isSetupComplete } from "@/lib/config";
import { getDriver } from "@/lib/db/registry";
import { getConnection } from "@/lib/editor-db";
import Header from "@/components/dashboard/Header";
import Sidebar from "@/components/dashboard/Sidebar";
import SidebarSkeleton from "@/components/dashboard/SidebarSkeleton";
import GlobalSearch, { SearchTrigger } from "@/components/dashboard/GlobalSearch";
import { loadNavData } from "@/lib/nav-data";
import { SessionCacheProvider } from "@/contexts/session-cache-context";
import { SchemaProvider } from "@/contexts/schema-context";
import { UpdateProvider } from "@/contexts/update-context";
import { EditorThemeProvider } from "@/contexts/editor-theme-context";
import { EngineProvider, type EngineInfo } from "@/contexts/engine-context";

export const dynamic = "force-dynamic";

async function SidebarLoader({ sessionId }: { sessionId: string }) {
  const { tables, storedProcedures, triggers } = await loadNavData(sessionId);
  return <Sidebar tables={tables} storedProcedures={storedProcedures} triggers={triggers} />;
}

async function SearchLoader({ sessionId }: { sessionId: string }) {
  const { tables, storedProcedures, triggers } = await loadNavData(sessionId);
  return <GlobalSearch tables={tables} storedProcedures={storedProcedures} triggers={triggers} />;
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!isSetupComplete()) {
    redirect("/setup");
  }

  const session = await getSession();
  if (!session.connected || !session.sessionId) {
    redirect("/connect");
  }

  // Resolved on the server so the UI can gate features from the first render,
  // without the browser ever importing a database driver.
  const driver = getDriver(session.engine ?? "sqlserver");
  const engineInfo: EngineInfo = {
    engine: driver.engine,
    engineLabel: driver.label,
    defaultSchema: driver.defaultSchema,
    formatterDialect: driver.formatterDialect,
    capabilities: driver.capabilities,
  };

  // The saved connection in use (if any) gives the header its name and color.
  const saved = session.connectionId ? getConnection(session.connectionId) : undefined;
  const connection = saved ? { id: saved.id, name: saved.name, color: saved.color ?? null } : null;

  return (
    <UpdateProvider>
    <SessionCacheProvider>
      <EngineProvider info={engineInfo}>
      <SchemaProvider>
        <EditorThemeProvider>
          <div className="flex h-screen flex-col overflow-hidden">
            <Header
              serverName={session.serverName ?? "Unknown server"}
              databaseName={session.databaseName ?? "Unknown database"}
              connection={connection}
              search={
                <Suspense fallback={<SearchTrigger disabled />}>
                  <SearchLoader sessionId={session.sessionId} />
                </Suspense>
              }
            />
            <div className="flex flex-1 overflow-hidden">
              <Suspense fallback={<SidebarSkeleton />}>
                <SidebarLoader sessionId={session.sessionId} />
              </Suspense>
              <main className="flex-1 overflow-auto bg-background">{children}</main>
            </div>
          </div>
        </EditorThemeProvider>
      </SchemaProvider>
      </EngineProvider>
    </SessionCacheProvider>
    </UpdateProvider>
  );
}
