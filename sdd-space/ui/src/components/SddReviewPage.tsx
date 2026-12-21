import { useEffect, useRef, useState } from "react";
import { RotateCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  reviewClient,
  runState,
  type ReviewClient,
  type SddInbox,
  type SddRef,
  type WorkItemInspection,
} from "@/lib/sdd-review";
import { graphKey } from "./knowledge-graph-model";
import { Pin, SddRunReview } from "./SddRunReview";
import { SddWorkflowBoard } from "./SddWorkflowBoard";
import { SddSourceChanges } from "./SddSourceChanges";
import { SddNotifications } from "./SddNotifications";
import { SddKnowledgeProposals } from "./SddKnowledgeProposals";

type ReviewView = "board" | "changes";

const titles: Record<ReviewView, string> = {
  board: "Workflow Runs",
  changes: "Source Changes",
};

type Selection = { kind: "item" | "run"; id: string };

function WorkItemDetail({ client, itemRef, onClose }: { client: ReviewClient; itemRef: SddRef; onClose: () => void }) {
  const [result, setResult] = useState<WorkItemInspection>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    client
      .workItem(itemRef, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
      .then((result) => {
        if (!controller.signal.aborted) setResult(result);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [client, itemRef]);
  return (
    <section className="grid min-w-0 gap-3 rounded-lg border bg-card p-5" aria-label="Linked Work Item">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="min-w-0 break-words font-semibold">{result?.item.name ?? "Work Item"}</h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close details
        </Button>
      </div>
      <Pin value={itemRef} />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {!error && !result ? (
        <p role="status" className="text-sm">
          Loading Work Item…
        </p>
      ) : null}
      {result ? (
        <>
          {result.item.description ? (
            <p className="whitespace-pre-wrap break-words text-sm">{result.item.description}</p>
          ) : null}
          <h3 className="text-sm font-medium">Workflow Runs</h3>
          {result.runs.length ? (
            <ul className="grid gap-1">
              {result.runs.map((run) => (
                <li key={run.id}>
                  <Button variant="link" size="sm" className="h-auto whitespace-normal break-all px-0" asChild>
                    <a href={`/sdd/runs?run=${encodeURIComponent(run.id)}`}>
                      {runState(run.state)} · {run.id}
                    </a>
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No workflow runs for this revision.</p>
          )}
        </>
      ) : null}
    </section>
  );
}

export function SddReviewPage({
  view,
  runId,
  workItem,
  onOpenRun,
  onSourceChangeAttention,
}: {
  view: ReviewView;
  runId: string | null;
  workItem: SddRef | null;
  onOpenRun: (id?: string) => void;
  onSourceChangeAttention: (count: number) => void;
}) {
  const [client] = useState<ReviewClient>(reviewClient);
  const [project, setProject] = useState<string>();
  const [projectError, setProjectError] = useState("");
  const [projectReload, setProjectReload] = useState(0);
  const [selectedItemId, setSelectedItemId] = useState<string>();
  const selected: Selection | null = runId
    ? { kind: "run", id: runId }
    : selectedItemId
      ? { kind: "item", id: selectedItemId }
      : null;
  const [inbox, setInbox] = useState<SddInbox | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const [listing, setListing] = useState(false);
  const [changeAttention, setChangeAttention] = useState(0);
  const [changeRefresh, setChangeRefresh] = useState(0);
  const details = useRef<HTMLDivElement>(null);
  const reload = () => setRefresh((value) => value + 1);
  const refreshChanges = () => setChangeRefresh((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    setProjectError("");
    client
      .status(AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
      .then(({ projectId }) => {
        if (!controller.signal.aborted) setProject(projectId);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setProjectError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [client, projectReload]);

  useEffect(() => {
    if (!project) return;
    const controller = new AbortController();
    const requestAttention = client.changeAttention;
    let pending = false;
    async function fetchAttention() {
      if (pending || document.hidden || controller.signal.aborted) return;
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const result = await requestAttention(signal);
        if (!controller.signal.aborted) {
          setChangeAttention(result.pending);
          onSourceChangeAttention(result.pending);
        }
      } catch {
        if (!controller.signal.aborted) {
          setChangeAttention(0);
          onSourceChangeAttention(0);
        }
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
  }, [client, project, changeRefresh, onSourceChangeAttention]);

  useEffect(() => {
    if (!project || view !== "board") return;
    const fetchInbox = client.inbox;
    const controller = new AbortController();
    let pending = false;
    async function fetchBoard() {
      if (pending || controller.signal.aborted) return;
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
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
  }, [client, project, refresh, offset, view]);

  function choose(kind: Selection["kind"], id: string) {
    if (kind === "run") {
      setSelectedItemId(undefined);
      onOpenRun(id);
    } else {
      setSelectedItemId(id);
      if (runId || workItem) onOpenRun();
    }
    details.current?.focus();
  }

  function showPage(next: number) {
    setInbox(null);
    setError("");
    setOffset(next);
  }

  const selectedRun = selected?.kind === "run" ? inbox?.runs.find(({ run }) => run.id === selected.id) : undefined;
  const selectedItem =
    selected?.kind === "item" ? inbox?.unstarted.find(({ ref }) => ref.id === selected.id) : undefined;

  return (
    <section className="mx-auto grid w-full min-w-0 max-w-7xl gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">{titles[view]}</h1>
          {project ? <p className="break-words text-sm text-muted-foreground">{project}</p> : null}
        </div>
        {project && view === "board" ? (
          <Button variant="outline" size="sm" onClick={reload}>
            <RotateCwIcon /> Refresh
          </Button>
        ) : null}
      </header>
      {project ? <SddNotifications client={client} refresh={refresh} onRun={(id) => choose("run", id)} /> : null}

      {!project ? (
        projectError ? (
          <div className="grid justify-items-start gap-3 rounded-lg border bg-card p-4">
            <p role="alert" className="text-sm">
              {projectError}
            </p>
            <Button size="sm" variant="outline" onClick={() => setProjectReload((value) => value + 1)}>
              Retry
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            Loading workspace project…
          </p>
        )
      ) : view === "changes" ? (
        <SddSourceChanges
          client={client}
          initialFilter={changeAttention ? "reviewable" : "all"}
          onQueueChange={refreshChanges}
          onRun={(id) => choose("run", id)}
        />
      ) : (
        <div className="grid min-w-0 gap-5">
          {workItem && !runId ? (
            <WorkItemDetail key={graphKey(workItem)} client={client} itemRef={workItem} onClose={() => onOpenRun()} />
          ) : null}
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
                {offset ? "No work on this page." : "No Work Items or workflow runs in this project."}
              </p>
            ) : null}
            {offset || inbox?.hasMore ? (
              <nav aria-label="Workflow board pages" className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={listing || !offset}
                  onClick={() => showPage(offset - 100)}
                >
                  Previous
                </Button>
                <span className="text-sm text-muted-foreground">Page {offset / 100 + 1}</span>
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
            <SddKnowledgeProposals client={client} refreshKey={refresh} />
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
              <section className="grid gap-2 rounded-lg border bg-card p-5" aria-label="Work Item">
                <h2 className="break-words font-semibold">{selectedItem.title}</h2>
                <p className="break-all text-xs text-muted-foreground">
                  Work Item {selectedItem.ref.id} · Revision {selectedItem.ref.revision}
                </p>
                {selectedItem.description ? (
                  <p className="whitespace-pre-wrap break-words text-sm">{selectedItem.description}</p>
                ) : null}
              </section>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
