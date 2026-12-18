import { useEffect, useRef, useState } from "react";
import { BellIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ReviewClient, SddNotification, SddNotificationPage } from "@/lib/sdd-review";

const labels: Record<SddNotification["kind"], string> = {
  approval: "Approval required",
  approval_expired: "Approval deadline expired",
  held: "Workflow held",
  failed: "Workflow failed",
};

function notificationId(item: SddNotification) {
  return `${item.runId}:${item.eventSequence}:${item.kind}`;
}

export function SddNotifications({
  client,
  refresh,
  onRun,
}: {
  client: ReviewClient;
  refresh: number;
  onRun: (id: string) => void;
}) {
  const [page, setPage] = useState<SddNotificationPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [ackError, setAckError] = useState("");
  const [busy, setBusy] = useState("");
  const [revision, setRevision] = useState(0);
  const seen = useRef(new Set<string>());
  const initialized = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let pending = false;
    let backoff = 5000;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fetchPage, backoff);
    };
    async function fetchPage() {
      if (pending || controller.signal.aborted) return;
      if (document.hidden) {
        schedule();
        return;
      }
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const result = await client.notifications(signal, offset);
        if (controller.signal.aborted) return;
        for (const item of result.notifications) {
          const key = notificationId(item);
          if (initialized.current && offset === 0 && item.delivery === "unread" && !seen.current.has(key)) {
            toast.warning(labels[item.kind], { id: key, description: item.title });
          }
          seen.current.add(key);
        }
        initialized.current = true;
        setPage(result);
        setError("");
        backoff = 5000;
      } catch (error) {
        if (controller.signal.aborted) return;
        setError((error as Error).message);
        backoff = Math.min(backoff * 2, 60000);
      } finally {
        pending = false;
        if (!controller.signal.aborted) schedule();
      }
    }
    function visible() {
      if (!document.hidden) {
        window.clearTimeout(timer);
        void fetchPage();
      }
    }
    void fetchPage();
    document.addEventListener("visibilitychange", visible);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", visible);
      window.clearTimeout(timer);
    };
  }, [client, offset, refresh, revision]);

  async function acknowledge(item: SddNotification) {
    setBusy(notificationId(item));
    setAckError("");
    try {
      const acknowledged = await client.acknowledgeNotification({
        runId: item.runId,
        eventSequence: item.eventSequence,
        kind: item.kind,
      });
      setPage((current) => {
        if (!current) return current;
        const previous = current.notifications.find((entry) => notificationId(entry) === notificationId(item));
        return {
          ...current,
          unread: previous?.delivery === "unread" ? Math.max(0, current.unread - 1) : current.unread,
          notifications: current.notifications.map((entry) =>
            notificationId(entry) === notificationId(item) ? acknowledged : entry,
          ),
        };
      });
      setRevision((value) => value + 1);
    } catch (error) {
      setAckError((error as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <details className="grid min-w-0 rounded-lg border bg-card p-3 text-sm">
      <summary className="cursor-pointer select-none font-medium">
        <span className="inline-flex items-center gap-2">
          <BellIcon className="size-4" aria-hidden="true" />
          Notifications
          {page ? (
            <span aria-live="polite" className="rounded-full bg-muted px-2 py-0.5 text-xs">
              {page.unread} unread
            </span>
          ) : null}
        </span>
      </summary>
      <div className="grid gap-3 pt-3">
        {error ? (
          <p role="alert" className="text-destructive">
            {error} · Retrying notification delivery.
          </p>
        ) : null}
        {ackError ? (
          <p role="alert" className="text-destructive">
            {ackError}
          </p>
        ) : null}
        {!page ? (
          <p role="status" className="text-muted-foreground">
            Loading notifications…
          </p>
        ) : page.notifications.length ? (
          <ul className="grid gap-2">
            {page.notifications.map((item) => (
              <li key={notificationId(item)} className="grid min-w-0 gap-1 rounded-md border p-3">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium">{labels[item.kind]}</span>
                  <span className="text-xs text-muted-foreground">
                    {item.delivery === "unread" ? "Unread" : "Read"}
                  </span>
                </div>
                <p className="break-words">{item.title}</p>
                <p className="break-words text-xs text-muted-foreground">
                  {item.step} · {new Date(item.occurredAt).toLocaleString()}
                </p>
                {item.deadline && item.kind === "approval" ? (
                  <p className="text-xs text-muted-foreground">Review by {new Date(item.deadline).toLocaleString()}</p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => onRun(item.runId)}>
                    Open run
                  </Button>
                  {item.delivery === "unread" ? (
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => acknowledge(item)}>
                      Mark read
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No workflow notifications on this page.</p>
        )}
        {offset || page?.hasMore ? (
          <nav aria-label="Notification pages" className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!offset || !!busy}
              onClick={() => setOffset((value) => value - 100)}
            >
              Previous
            </Button>
            <span>Page {offset / 100 + 1}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!page?.hasMore || !!busy}
              onClick={() => setOffset((value) => value + 100)}
            >
              Next
            </Button>
          </nav>
        ) : null}
      </div>
    </details>
  );
}
