import { useState } from "react";
import { UsersIcon } from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * What a person sees when they open an invite link. It asks for one thing — what to call them — because that name
 * is what will sit next to everything they do here.
 */
export function JoinPage({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <main className="grid min-h-screen place-items-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-md gap-5 p-6">
        <div>
          <h1 className="m-0 flex items-center gap-2 text-xl font-semibold tracking-tight">
            <UsersIcon className="size-5 text-primary" /> Join this workspace
          </h1>
          <p className={`mt-2 ${mutedTextClass}`}>
            You have been invited to work in a Vibe Kanban workspace. Tell it
            what to call you — this name appears next to anything you approve,
            answer, or say to an agent.
          </p>
        </div>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            setBusy(true);
            setError(null);
            try {
              const joined = await api.join(
                token,
                String(data.get("displayName") || ""),
              );
              // Where to go comes from the invite record, never from the URL: a destination a visitor could set
              // would be an open redirect. A full load, so the app starts with the session cookie just set.
              const landing = joined.landing || "/";
              window.location.replace(
                /^\/[A-Za-z0-9/_-]*$/.test(landing) ? landing : "/",
              );
            } catch (err) {
              setError(err instanceof Error ? err.message : "Could not join");
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Your name</Label>
            <Input
              name="displayName"
              required
              autoFocus
              maxLength={40}
              placeholder="Minh"
              autoComplete="nickname"
            />
          </div>
          {error ? (
            <p className="m-0 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={busy || !token}>
            {busy ? "Joining…" : "Join"}
          </Button>
          {token ? null : (
            <p className={mutedTextClass}>
              This link is missing its invite token. Ask whoever sent it for a
              fresh one.
            </p>
          )}
        </form>
      </Card>
    </main>
  );
}
