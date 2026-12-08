"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import {
  Braces,
  Code2,
  Eye,
  Table2,
  LayoutDashboard,
  ChevronDown,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  History,
  Search,
  X,
  Zap,
} from "lucide-react";
import type { TableInfo, StoredProcedureInfo, TriggerInfo } from "@/types/db";
import { useEngine } from "@/contexts/engine-context";
import { tableHref, viewHref, procedureHref, triggerHref } from "@/lib/nav-links";

type Section = "tables" | "views" | "procedures" | "triggers";

interface SidebarProps {
  tables: TableInfo[];
  storedProcedures: StoredProcedureInfo[];
  triggers: TriggerInfo[];
}

export default function Sidebar({ tables, storedProcedures, triggers }: SidebarProps) {
  const { capabilities } = useEngine();
  const pathname = usePathname();
  const [tableSearch, setTableSearch] = useState("");
  const [viewSearch, setViewSearch] = useState("");
  const [procedureSearch, setProcedureSearch] = useState("");
  const [triggerSearch, setTriggerSearch] = useState("");
  const [activeSection, setActiveSection] = useState<Section | null>(() => sectionForPath(pathname));
  const [isCollapsed, setIsCollapsed] = useState(false);
  const asideRef = useRef<HTMLElement>(null);

  // When the route moves to an object (from this list, global search, or a
  // link elsewhere), open its section so the selected item stays visible.
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    const section = sectionForPath(pathname);
    if (section && section !== activeSection) {
      setActiveSection(section);
      setTableSearch("");
      setViewSearch("");
      setProcedureSearch("");
      setTriggerSearch("");
    }
  }

  // Bring the selected item into view after navigation.
  useEffect(() => {
    asideRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"][data-object-link]')
      ?.scrollIntoView({ block: "nearest" });
  }, [pathname, activeSection]);

  // What the engine calls a table.
  const tableNoun = capabilities.queryLanguage === "sql" ? "Tables" : "Collections";
  const baseTables = useMemo(() => tables.filter((t) => t.type !== "VIEW"), [tables]);
  const views = useMemo(() => tables.filter((t) => t.type === "VIEW"), [tables]);

  const navLinks = [
    { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
    {
      href: "/dashboard/editor",
      label: capabilities.queryLanguage === "sql" ? "SQL Editor" : "Query Editor",
      icon: Code2,
    },
    { href: "/dashboard/history", label: "History", icon: History },
    { href: "/dashboard/settings", label: "Settings", icon: Settings },
  ];

  const toggleSection = (section: Section) => {
    setActiveSection((current) => (current === section ? null : section));
    setTableSearch("");
    setViewSearch("");
    setProcedureSearch("");
    setTriggerSearch("");
  };
  const toggleTables = () => toggleSection("tables");
  const toggleViews = () => toggleSection("views");
  const toggleProcedures = () => toggleSection("procedures");
  const toggleTriggers = () => toggleSection("triggers");

  const filteredTables = useMemo(() => filterByName(baseTables, tableSearch), [baseTables, tableSearch]);
  const filteredViews = useMemo(() => filterByName(views, viewSearch), [views, viewSearch]);

  // Showing only the name hides real collisions once a database has more than
  // one schema, which is the norm in Postgres. Group by schema when the engine
  // has a schema tier and more than one is actually in use.
  const tablesBySchema = useMemo(() => groupBySchema(filteredTables), [filteredTables]);
  const viewsBySchema = useMemo(() => groupBySchema(filteredViews), [filteredViews]);

  const showSchemaGroups = capabilities.schemas && tablesBySchema.length > 1;
  const showViewSchemaGroups = capabilities.schemas && viewsBySchema.length > 1;

  const filteredTriggers = useMemo(() => {
    if (!triggerSearch) return triggers;
    const q = triggerSearch.toLowerCase();
    return triggers.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.tableName.toLowerCase().includes(q) ||
        t.schema.toLowerCase().includes(q),
    );
  }, [triggers, triggerSearch]);
  const triggersBySchema = useMemo(() => groupBySchema(filteredTriggers), [filteredTriggers]);
  const showTriggerSchemaGroups = capabilities.schemas && triggersBySchema.length > 1;

  const pq = procedureSearch.toLowerCase();
  const filteredProcedures = procedureSearch
    ? storedProcedures.filter(
        (p) =>
          p.name.toLowerCase().includes(pq) ||
          p.schema.toLowerCase().includes(pq),
      )
    : storedProcedures;

  return (
    <aside
      ref={asideRef}
      className={cn(
        "flex-shrink-0 border-r bg-zinc-50 dark:bg-zinc-900 flex flex-col transition-all duration-200 overflow-hidden",
        isCollapsed ? "w-12" : "w-60",
      )}
    >
      {/* Nav */}
      <div className="p-2 border-b">
        <div className="flex items-center justify-between px-2 py-1">
          {!isCollapsed && (
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Navigation
            </p>
          )}
          <button
            onClick={() => setIsCollapsed((prev) => !prev)}
            title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "rounded-md p-0.5 text-muted-foreground hover:text-foreground hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors",
              isCollapsed && "mx-auto",
            )}
          >
            {isCollapsed ? (
              <PanelLeftOpen className="h-3.5 w-3.5" />
            ) : (
              <PanelLeftClose className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
        <nav className="space-y-0.5">
          {navLinks.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              title={isCollapsed ? label : undefined}
              className={cn(
                "flex items-center rounded-md transition-colors",
                isCollapsed
                  ? "justify-center px-2 py-2"
                  : "gap-2 px-2 py-1.5 text-sm",
                pathname === href
                  ? "bg-primary/10 text-primary font-medium"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800",
              )}
            >
              <Icon className="h-4 w-4 flex-shrink-0" />
              {!isCollapsed && label}
            </Link>
          ))}
        </nav>
      </div>

      {!isCollapsed && (
        <div className="flex-1 min-h-0 flex flex-col py-3">

          {/* Tables — always first */}
          <div className={cn("flex flex-col px-3", activeSection === "tables" && "flex-1 min-h-0")}>
            <button
              onClick={toggleTables}
              className="flex items-center gap-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 py-1 w-full hover:text-foreground transition-colors"
            >
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform",
                  activeSection === "tables" && "rotate-180",
                )}
              />
              {tableNoun} ({baseTables.length})
            </button>
            {activeSection === "tables" && (
              <>
                <div className="relative mb-1.5 px-2">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
                  <input
                    value={tableSearch}
                    onChange={(e) => setTableSearch(e.target.value)}
                    placeholder={`Filter ${tableNoun.toLowerCase()}…`}
                    className="w-full pl-6 pr-5 py-1 text-xs rounded-md bg-zinc-100 dark:bg-zinc-800 border-0 outline-none focus:ring-1 focus:ring-primary/50 placeholder:text-muted-foreground"
                  />
                  {tableSearch && (
                    <button
                      onClick={() => setTableSearch("")}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <ScrollArea className="flex-1 min-h-0">
                  <nav className="space-y-0.5 pr-2">
                    {tablesBySchema.map(([schemaName, schemaTables]) => (
                    <div key={schemaName} className="space-y-0.5">
                    {showSchemaGroups && (
                      <p className="px-2 pt-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {schemaName}
                      </p>
                    )}
                    {schemaTables.map((table) => {
                      const href = tableHref(table.fullName);
                      const isActive = isActivePath(pathname, href);
                      return (
                        <Link
                          key={table.fullName}
                          href={href}
                          aria-current={isActive ? "page" : undefined}
                          data-object-link
                          className={cn(
                            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors min-w-0",
                            isActive
                              ? "bg-primary/10 text-primary font-medium"
                              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800",
                          )}
                        >
                          <Table2 className="h-3.5 w-3.5 flex-shrink-0" />
                          <span className="truncate min-w-0 flex-1" title={table.fullName}>
                            {table.name}
                          </span>
                        </Link>
                      );
                    })}
                    </div>
                    ))}
                    {filteredTables.length === 0 && (
                      <p className="px-2 py-2 text-xs text-muted-foreground">
                        No {tableNoun.toLowerCase()} found.
                      </p>
                    )}
                  </nav>
                </ScrollArea>
              </>
            )}
          </div>

          {/* Views */}
          {capabilities.views && (
          <div className={cn("flex flex-col px-3", activeSection === "views" && "flex-1 min-h-0")}>
            <button
              onClick={toggleViews}
              className="flex items-center gap-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 py-1 w-full hover:text-foreground transition-colors"
            >
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform",
                  activeSection === "views" && "rotate-180",
                )}
              />
              Views ({views.length})
            </button>
            {activeSection === "views" && (
              <>
                <div className="relative mb-1.5 px-2">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
                  <input
                    value={viewSearch}
                    onChange={(e) => setViewSearch(e.target.value)}
                    placeholder="Filter views…"
                    className="w-full pl-6 pr-5 py-1 text-xs rounded-md bg-zinc-100 dark:bg-zinc-800 border-0 outline-none focus:ring-1 focus:ring-primary/50 placeholder:text-muted-foreground"
                  />
                  {viewSearch && (
                    <button
                      onClick={() => setViewSearch("")}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <ScrollArea className="flex-1 min-h-0">
                  <nav className="space-y-0.5 pr-2">
                    {viewsBySchema.map(([schemaName, schemaViews]) => (
                    <div key={schemaName} className="space-y-0.5">
                    {showViewSchemaGroups && (
                      <p className="px-2 pt-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {schemaName}
                      </p>
                    )}
                    {schemaViews.map((view) => {
                      const href = viewHref(view.fullName);
                      const isActive = isActivePath(pathname, href);
                      return (
                        <Link
                          key={view.fullName}
                          href={href}
                          aria-current={isActive ? "page" : undefined}
                          data-object-link
                          className={cn(
                            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors min-w-0",
                            isActive
                              ? "bg-primary/10 text-primary font-medium"
                              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800",
                          )}
                        >
                          <Eye className="h-3.5 w-3.5 flex-shrink-0" />
                          <span className="truncate min-w-0 flex-1" title={view.fullName}>
                            {view.name}
                          </span>
                        </Link>
                      );
                    })}
                    </div>
                    ))}
                    {filteredViews.length === 0 && (
                      <p className="px-2 py-2 text-xs text-muted-foreground">No views found.</p>
                    )}
                  </nav>
                </ScrollArea>
              </>
            )}
          </div>
          )}

          {/* Stored Procedures */}
          {capabilities.storedProcedures && (
          <div className={cn("flex flex-col px-3", activeSection === "procedures" && "flex-1 min-h-0")}>
            <button
              onClick={toggleProcedures}
              className="flex items-center gap-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 py-1 w-full hover:text-foreground transition-colors"
            >
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform",
                  activeSection === "procedures" && "rotate-180",
                )}
              />
              Stored Procedures ({storedProcedures.length})
            </button>
            {activeSection === "procedures" && (
              <>
                <div className="relative mb-1.5 px-2">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
                  <input
                    value={procedureSearch}
                    onChange={(e) => setProcedureSearch(e.target.value)}
                    placeholder="Filter procedures…"
                    className="w-full pl-6 pr-5 py-1 text-xs rounded-md bg-zinc-100 dark:bg-zinc-800 border-0 outline-none focus:ring-1 focus:ring-primary/50 placeholder:text-muted-foreground"
                  />
                  {procedureSearch && (
                    <button
                      onClick={() => setProcedureSearch("")}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <ScrollArea className="flex-1 min-h-0">
                  <nav className="space-y-0.5 pr-2">
                    {filteredProcedures.map((sp) => {
                      const href = procedureHref(sp.fullName);
                      const isActive = isActivePath(pathname, href);
                      return (
                        <Link
                          key={sp.fullName}
                          href={href}
                          aria-current={isActive ? "page" : undefined}
                          data-object-link
                          className={cn(
                            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors min-w-0",
                            isActive
                              ? "bg-primary/10 text-primary font-medium"
                              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800",
                          )}
                        >
                          <Braces className="h-3.5 w-3.5 flex-shrink-0" />
                          <span className="truncate min-w-0 flex-1" title={sp.fullName}>
                            {sp.name}
                          </span>
                        </Link>
                      );
                    })}
                    {filteredProcedures.length === 0 && (
                      <p className="px-2 py-2 text-xs text-muted-foreground">No procedures found.</p>
                    )}
                  </nav>
                </ScrollArea>
              </>
            )}
          </div>
          )}

          {/* Triggers — collected from every table, shown as table.trigger */}
          {capabilities.triggers && (
          <div className={cn("flex flex-col px-3", activeSection === "triggers" && "flex-1 min-h-0")}>
            <button
              onClick={toggleTriggers}
              className="flex items-center gap-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 py-1 w-full hover:text-foreground transition-colors"
            >
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform",
                  activeSection === "triggers" && "rotate-180",
                )}
              />
              Triggers ({triggers.length})
            </button>
            {activeSection === "triggers" && (
              <>
                <div className="relative mb-1.5 px-2">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
                  <input
                    value={triggerSearch}
                    onChange={(e) => setTriggerSearch(e.target.value)}
                    placeholder="Filter triggers…"
                    className="w-full pl-6 pr-5 py-1 text-xs rounded-md bg-zinc-100 dark:bg-zinc-800 border-0 outline-none focus:ring-1 focus:ring-primary/50 placeholder:text-muted-foreground"
                  />
                  {triggerSearch && (
                    <button
                      onClick={() => setTriggerSearch("")}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <ScrollArea className="flex-1 min-h-0">
                  <nav className="space-y-0.5 pr-2">
                    {triggersBySchema.map(([schemaName, schemaTriggers]) => (
                    <div key={schemaName} className="space-y-0.5">
                    {showTriggerSchemaGroups && (
                      <p className="px-2 pt-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {schemaName}
                      </p>
                    )}
                    {schemaTriggers.map((trigger) => {
                      const href = triggerHref(trigger);
                      const isActive = isActivePath(pathname, href);
                      const label = `${trigger.tableName}.${trigger.name}`;
                      return (
                        <Link
                          key={href}
                          href={href}
                          aria-current={isActive ? "page" : undefined}
                          data-object-link
                          className={cn(
                            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors min-w-0",
                            isActive
                              ? "bg-primary/10 text-primary font-medium"
                              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800",
                          )}
                        >
                          <Zap className="h-3.5 w-3.5 flex-shrink-0" />
                          <span className="truncate min-w-0 flex-1" title={`${trigger.schema}.${label}`}>
                            {label}
                          </span>
                        </Link>
                      );
                    })}
                    </div>
                    ))}
                    {filteredTriggers.length === 0 && (
                      <p className="px-2 py-2 text-xs text-muted-foreground">No triggers found.</p>
                    )}
                  </nav>
                </ScrollArea>
              </>
            )}
          </div>
          )}

        </div>
      )}
    </aside>
  );
}

function filterByName(items: TableInfo[], search: string): TableInfo[] {
  if (!search) return items;
  const q = search.toLowerCase();
  return items.filter(
    (t) => t.name.toLowerCase().includes(q) || t.schema.toLowerCase().includes(q),
  );
}

function groupBySchema<T extends { schema: string }>(items: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const t of items) {
    if (!groups.has(t.schema)) groups.set(t.schema, []);
    groups.get(t.schema)!.push(t);
  }
  return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
}

function sectionForPath(pathname: string): Section | null {
  if (pathname.startsWith("/dashboard/tables/")) return "tables";
  if (pathname.startsWith("/dashboard/views/")) return "views";
  if (pathname.startsWith("/dashboard/procedures/")) return "procedures";
  if (pathname.startsWith("/dashboard/triggers/")) return "triggers";
  return null;
}

// Hrefs may carry a query string (tables add ?tab=…) and encode names, while
// the pathname has neither; compare just the decoded path.
function isActivePath(pathname: string, href: string): boolean {
  return safeDecode(href.split("?")[0]) === safeDecode(pathname);
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
