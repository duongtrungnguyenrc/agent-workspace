import { useEffect, useRef, useState, type FormEvent } from "react";
import { RotateCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  reviewClient,
  type ReviewClient,
  type SddInbox,
} from "@/lib/sdd-review";
import { SddRunReview } from "./SddRunReview";
import { SddWorkflowBoard } from "./SddWorkflowBoard";
import { SddKnowledgeExplorer } from "./SddKnowledgeExplorer";
import { SddSourceChanges } from "./SddSourceChanges";

type Selection = { kind: "item" | "run"; id: string };

export function SddReviewPage() {
  const [client, setClient] = useState<ReviewClient | null>(null);
  const [selected, setSelected] = useState<Selection | null>(() => {
    const run = new URLSearchParams(location.search).get("run");
    return run ? { kind: "run", id: run } : null;
  });
  const [inbox, setInbox] = useState<SddInbox | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const [listing, setListing] = useState(false);
  const [view, setView] = useState<"board" | "knowledge" | "changes">("board");
  const [changeAttention, setChangeAttention] = useState(0);
  const [changeRefresh, setChangeRefresh] = useState(0);
  const details = useRef<HTMLDivElement>(null);
  const reload = () => setRefresh((value) => value + 1);
  const refreshChanges = () => setChangeRefresh((value) => value + 1);

  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    const requestAttention = client.changeAttention;
    let pending = false;
    async function fetchAttention() {
      if (pending || document.hidden || controller.signal.aborted) return;
      pending = true;
      try {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(8000),
        ]);
        const result = await requestAttention(signal);
        if (!controller.signal.aborted) setChangeAttention(result.pending);
      } catch {
        if (!controller.signal.aborted) setChangeAttention(0);
      } finally {
        pending = false;
      }
    }
    void fetchAttention();
    const timer = window.setInterval(fetchAttention, 15000);
    document.addEventListener("visibilitychange", fetchAttention);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", fetchAttention);
      controller.abort();
    };
  }, [client, changeRefresh]);

  useEffect(() => {
    if (!client || view !== "board") return;
    const fetchInbox = client.inbox;
    const controller = new AbortController();
    let pending = false;
    async function fetchBoard() {
      if (pending || controller.signal.aborted) return;
      pending = true;
      try {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(8000),
        ]);
        const page = await fetchInbox(signal, offset);
        if (!controller.signal.aborted) {
          setInbox(page);
          setError("");
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setInbox(null);
          setError((error as Error).message);
        }
      } finally {
        pending = false;
        if (!controller.signal.aborted) setListing(false);
      }
    }
    function refreshVisibleBoard() {
      if (!document.hidden) void fetchBoard();
    }
    setListing(true);
    void fetchBoard();
    const timer = window.setInterval(refreshVisibleBoard, 5000);
    document.addEventListener("visibilitychange", refreshVisibleBoard);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisibleBoard);
      controller.abort();
    };
  }, [client, refresh, offset, view]);

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setClient(
      reviewClient(
        String(values.get("project")).trim(),
        String(values.get("token")).trim(),
      ),
    );
    event.currentTarget.reset();
  }

  function choose(kind: Selection["kind"], id: string) {
    setSelected({ kind, id });
    const url = new URL(location.href);
    if (kind === "run") url.searchParams.set("run", id);
    else url.searchParams.delete("run");
    history.replaceState({}, "", url);
    details.current?.focus();
  }

  function showPage(next: number) {
    setInbox(null);
    setError("");
    setOffset(next);
  }

  const selectedRun =
    selected?.kind === "run"
      ? inbox?.runs.find(({ run }) => run.id === selected.id)
      : undefined;
  const selectedItem =
    selected?.kind === "item"
      ? inbox?.unstarted.find(({ ref }) => ref.id === selected.id)
      : undefined;

  return (
    <section className="mx-auto grid w-full min-w-0 max-w-7xl gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">SDD Review</h1>
        {client ? (
          <div className="flex gap-2">
            {view === "board" ? (
              <Button variant="outline" size="sm" onClick={reload}>
                <RotateCwIcon /> Refresh
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setClient(null);
                setOffset(0);
                setInbox(null);
                setError("");
                setChangeAttention(0);
                setView("board");
              }}
            >
              Disconnect
            </Button>
          </div>
        ) : null}
      </header>
      {client ? (
        <nav aria-label="SDD workspace views" className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant={view === "board" ? "secondary" : "ghost"}
            aria-pressed={view === "board"}
            onClick={() => setView("board")}
          >
            Workflow board
          </Button>
          <Button
            size="sm"
            variant={view === "knowledge" ? "secondary" : "ghost"}
            aria-pressed={view === "knowledge"}
            onClick={() => setView("knowledge")}
          >
            Knowledge
          </Button>
          <Button
            size="sm"
            variant={view === "changes" ? "secondary" : "ghost"}
            aria-pressed={view === "changes"}
            aria-label={
              changeAttention
                ? `Changes, ${changeAttention} awaiting your review`
                : undefined
            }
            onClick={() => setView("changes")}
          >
            Changes
            {changeAttention ? (
              <span
                aria-hidden="true"
                className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground"
              >
                {changeAttention}
              </span>
            ) : null}
          </Button>
        </nav>
      ) : null}

      {!client ? (
        <form
          onSubmit={connect}
          className="grid max-w-md gap-4 rounded-lg border bg-card p-5"
        >
          <div className="grid gap-2">
            <Label htmlFor="sdd-review-project">Project ID</Label>
            <Input id="sdd-review-project" name="project" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="sdd-review-token">Local SDD token</Label>
            <Input
              id="sdd-review-token"
              name="token"
              type="password"
              autoComplete="off"
              required
            />
          </div>
          <Button className="justify-self-start" type="submit">
            Open review inbox
          </Button>
        </form>
      ) : view === "knowledge" ? (
        <SddKnowledgeExplorer client={client} />
      ) : view === "changes" ? (
        <SddSourceChanges
          client={client}
          initialFilter={changeAttention ? "reviewable" : "all"}
          onQueueChange={refreshChanges}
          onRun={(id) => {
            choose("run", id);
            setView("board");
          }}
        />
      ) : (
        <>
          <section aria-label="Workflow board" className="grid min-w-0 gap-3">
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            {!inbox && !error ? (
              <p className="text-sm text-muted-foreground" role="status">
                Loading workflow board…
              </p>
            ) : null}
            {inbox && (inbox.runs.length || inbox.unstarted.length) ? (
              <SddWorkflowBoard
                inbox={inbox}
                selected={selected}
                onRun={(id) => choose("run", id)}
                onItem={(id) => choose("item", id)}
              />
            ) : inbox ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                {offset
                  ? "No work on this page."
                  : "No Work Items or workflow runs in this project."}
              </p>
            ) : null}
            {offset || inbox?.hasMore ? (
              <nav
                aria-label="Workflow board pages"
                className="flex flex-wrap items-center gap-2"
              >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={listing || !offset}
                  onClick={() => showPage(offset - 100)}
                >
                  Previous
                </Button>
                <span className="text-sm text-muted-foreground">
                  Page {offset / 100 + 1}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={listing || !inbox?.hasMore}
                  onClick={() => showPage(offset + 100)}
                >
                  Next
                </Button>
              </nav>
            ) : null}
          </section>
          <div ref={details} tabIndex={-1} className="min-w-0 scroll-mt-4">
            {selected?.kind === "run" && !error ? (
              <SddRunReview
                key={selected.id}
                client={client}
                runId={selected.id}
                refresh={`${refresh}:${selectedRun?.run.version ?? ""}:${selectedRun?.title ?? ""}`}
                onChange={reload}
              />
            ) : selectedItem ? (
              <section
                className="grid gap-2 rounded-lg border bg-card p-5"
                aria-label="Work Item"
              >
                <h2 className="break-words font-semibold">
                  {selectedItem.title}
                </h2>
                <p className="break-all text-xs text-muted-foreground">
                  Work Item {selectedItem.ref.id} · Revision{" "}
                  {selectedItem.ref.revision}
                </p>
                {selectedItem.description ? (
                  <p className="whitespace-pre-wrap break-words text-sm">
                    {selectedItem.description}
                  </p>
                ) : null}
              </section>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
