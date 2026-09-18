import { useState, type FormEvent } from "react";
import { KeyRoundIcon, LoaderCircleIcon, ShieldCheckIcon } from "lucide-react";
import { api } from "../lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function LoginPage({
  onAuthenticated,
}: {
  onAuthenticated: () => void;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      await api.login(password);
      setPassword("");
      onAuthenticated();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Login failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="relative grid min-h-screen place-items-center overflow-hidden bg-background px-5 py-12 text-foreground">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_15%,color-mix(in_oklab,var(--primary)_18%,transparent),transparent_32%),radial-gradient(circle_at_85%_80%,color-mix(in_oklab,var(--chart-2)_16%,transparent),transparent_35%)]" />
      <Card className="relative w-full max-w-md overflow-hidden border-primary/15 p-0 shadow-2xl shadow-black/10">
        <div className="border-b bg-muted/35 px-7 py-6">
          <div className="mb-5 grid size-12 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/20">
            <ShieldCheckIcon className="size-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Secure workspace access
          </h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            This Vibe Kanban instance is available on the local network.
            Authenticate before opening tickets, agents, or gateway controls.
          </p>
        </div>
        <form className="grid gap-4 px-7 py-6" onSubmit={submit}>
          <div className="grid gap-2">
            <Label htmlFor="workspace-password">Workspace password</Label>
            <div className="relative">
              <KeyRoundIcon className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="workspace-password"
                className="pl-9"
                type="password"
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          </div>
          {error ? (
            <p className="m-0 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={!password || loading}>
            {loading ? (
              <LoaderCircleIcon className="animate-spin" />
            ) : (
              <ShieldCheckIcon />
            )}{" "}
            Authenticate
          </Button>
        </form>
      </Card>
    </main>
  );
}
