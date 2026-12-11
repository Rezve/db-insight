import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { isSetupComplete } from "@/lib/config";
import { getCredentials } from "@/lib/session-store";
import ConnectionForm from "@/components/connect/ConnectionForm";

export const dynamic = "force-dynamic";

export default async function ConnectPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  if (!isSetupComplete()) {
    redirect("/setup");
  }

  const session = await getSession();
  const connected = !!(session.connected && session.sessionId);
  // `?new=1` comes from the dashboard's database switcher: show the form while
  // staying connected. The current session is replaced only once the new one works.
  const addingConnection = (await searchParams).new === "1";
  if (connected && !addingConnection) {
    redirect("/dashboard");
  }
  const canGoBack = connected && !!getCredentials(session.sessionId!);

  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-900 p-4">
      <div className="w-full max-w-md">
        {canGoBack && (
          <div className="mb-4 text-center">
            <Link
              href="/dashboard"
              className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              ← Back to dashboard{" "}
              <span className="opacity-70">
                (connected to {session.databaseName} on {session.serverName})
              </span>
            </Link>
          </div>
        )}
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
            DB Analysis Tool
          </h1>
          <p className="text-sm text-zinc-500 mt-1">
            {canGoBack ? "Connect to another database" : "Connect to your database"}
          </p>
        </div>
        <ConnectionForm />
      </div>
    </div>
  );
}
