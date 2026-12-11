"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { LogOut, Loader2, RefreshCw } from "lucide-react";
import { useSessionCacheContext } from "@/contexts/session-cache-context";
import UpdateChecker from "@/components/dashboard/UpdateChecker";
import McpStatus from "@/components/dashboard/McpStatus";
import DatabaseSwitcher, { type CurrentConnection } from "@/components/dashboard/DatabaseSwitcher";

interface HeaderProps {
  serverName: string;
  databaseName: string;
  /** The saved connection in use, when connected through one. */
  connection?: CurrentConnection | null;
  /** Global search trigger, streamed in once the object lists are loaded. */
  search?: React.ReactNode;
}

const MAX_SERVER_LABEL = 30;

function formatServerName(name: string): string {
  if (name.includes("://")) {
    try {
      return new URL(name).hostname;
    } catch {
      // fall through to plain-string handling
    }
  }
  return name.length > MAX_SERVER_LABEL
    ? name.slice(0, MAX_SERVER_LABEL) + "…"
    : name;
}

export default function Header({ serverName, databaseName, connection = null, search }: HeaderProps) {
  const router = useRouter();
  const [disconnecting, setDisconnecting] = useState(false);
  const { enabled, invalidate } = useSessionCacheContext();

  async function handleDisconnect() {
    setDisconnecting(true);
    invalidate();
    try {
      await fetch("/api/disconnect", { method: "POST" });
      toast.success("Disconnected");
      router.push("/connect");
    } catch {
      toast.error("Failed to disconnect");
      setDisconnecting(false);
    }
  }

  return (
    <header className="flex h-9 items-center gap-2 border-b bg-background px-3">
      <div className="flex items-center flex-1 min-w-0 -ml-1.5">
        <DatabaseSwitcher
          serverName={serverName}
          serverLabel={formatServerName(serverName)}
          databaseName={databaseName}
          connection={connection}
        />
      </div>
      {search && <div className="w-full max-w-sm min-w-0 shrink">{search}</div>}
      <div className="flex flex-1 items-center justify-end gap-2 min-w-0">
      <McpStatus />
      <UpdateChecker />
      {enabled && (
        <Button
          variant="ghost"
          size="sm"
          onClick={invalidate}
          className="h-6 w-6 p-0 text-muted-foreground hover:text-primary"
          title="Sync — refresh all cached data"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={handleDisconnect}
        disabled={disconnecting}
        className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
        title="Disconnect"
      >
        {disconnecting ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <LogOut className="h-3.5 w-3.5" />
        )}
      </Button>
      </div>
    </header>
  );
}
