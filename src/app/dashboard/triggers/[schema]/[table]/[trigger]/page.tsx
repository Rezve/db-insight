import Link from "next/link";
import { Table2 } from "lucide-react";
import { getSession } from "@/lib/session";
import { getSessionDriver, runIntrospection } from "@/lib/db";
import { getDriver } from "@/lib/db/registry";
import SpCodeViewer from "@/components/procedures/SpCodeViewer";

interface Props {
  params: Promise<{ schema: string; table: string; trigger: string }>;
}

interface TriggerDetails {
  definition: string | null;
  timing: string;
  events: string | null;
  level: string;
  isDisabled: boolean | number;
  created?: Date | string | null;
  modified?: Date | string | null;
}

export default async function TriggerPage({ params }: Props) {
  const raw = await params;
  const schema = decodeURIComponent(raw.schema);
  const tableName = decodeURIComponent(raw.table);
  const name = decodeURIComponent(raw.trigger);

  const session = await getSession();
  const engine = session.engine ?? "sqlserver";
  const { capabilities } = getDriver(engine);

  let details: TriggerDetails | null = null;

  if (session.connected && session.sessionId) {
    try {
      const driver = getSessionDriver(session.sessionId);
      const rows = await runIntrospection<TriggerDetails>(
        session.sessionId,
        driver.introspection.triggerDetails(schema, tableName, name)
      );
      details = rows[0] ?? null;
    } catch {
      // details stay null
    }
  }

  const facts: [string, string][] = details
    ? [
        ["Fires", `${details.timing} ${details.events ?? ""}`.trim()],
        ["For each", details.level],
        ["Status", details.isDisabled ? "Disabled" : "Enabled"],
        ...(details.created ? [["Created", formatDate(details.created)] as [string, string]] : []),
        ...(details.modified ? [["Modified", formatDate(details.modified)] as [string, string]] : []),
      ]
    : [];

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="px-6 py-4 border-b flex-shrink-0 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground uppercase tracking-wider font-medium mb-0.5">
            Trigger{capabilities.schemas && <span className="normal-case"> · {schema}</span>}
          </p>
          <h1 className="text-lg font-semibold font-mono truncate">
            {tableName}.{name}
          </h1>
        </div>
        <Link
          href={`/dashboard/tables/${encodeURIComponent(`${schema}.${tableName}`)}?tab=schema`}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors flex-shrink-0"
        >
          <Table2 className="h-3.5 w-3.5" />
          <span className="font-mono">{tableName}</span>
        </Link>
      </div>

      {facts.length > 0 && (
        <dl className="px-6 py-3 border-b flex-shrink-0 flex flex-wrap gap-x-8 gap-y-2 text-sm">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd
                className={
                  label === "Status" && details?.isDisabled
                    ? "font-medium text-amber-600 dark:text-amber-500"
                    : "font-medium"
                }
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <div className="flex-1 overflow-hidden">
        {details?.definition ? (
          <SpCodeViewer definition={details.definition} />
        ) : (
          <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
            {details ? "No definition available for" : "Trigger not found:"}
            <span className="font-mono mx-1">
              {tableName}.{name}
            </span>
            {details && engine === "sqlserver" &&
              "(it may be encrypted, or you may lack VIEW DEFINITION permission)"}
          </div>
        )}
      </div>
    </div>
  );
}

function formatDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}
