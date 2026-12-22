import { useEffect, useState } from "react";
import { CheckIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { KnowledgeProposalItem, ReviewClient } from "@/lib/sdd-review";
import { Pin } from "./SddRunReview";

export function SddKnowledgeProposals({ client, refreshKey }: { client: ReviewClient; refreshKey: number }) {
  const [items, setItems] = useState<KnowledgeProposalItem[]>([]);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    client
      .knowledgeProposals(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setItems(result.proposals);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [client, refreshKey]);

  async function decide(item: KnowledgeProposalItem, decision: "confirm" | "reject") {
    const ref = item.kind === "claim" ? item.claim.ref : item.relationship.ref;
    setBusyId(ref.id);
    setError("");
    try {
      await client.resolveKnowledgeProposal({ reviewed: ref, decision });
      setItems((current) =>
        current.filter((entry) => (entry.kind === "claim" ? entry.claim.ref.id : entry.relationship.ref.id) !== ref.id),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  }

  if (!items.length && !error) return null;

  return (
    <Card className="grid min-w-0 gap-3 p-4" aria-label="Proposed knowledge">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Proposed knowledge (inferred)</h2>
          <p className="text-xs text-muted-foreground">
            Agent-proposed claims and relationships awaiting human confirmation before becoming authoritative context.
          </p>
        </div>
        <Badge variant="outline">{items.length}</Badge>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <ul className="m-0 grid list-none gap-2 p-0">
        {items.map((item) => {
          const isClaim = item.kind === "claim";
          const ref = isClaim ? item.claim.ref : item.relationship.ref;
          const busy = busyId === ref.id;
          return (
            <li key={ref.id} className="grid gap-2 rounded-lg border bg-amber-500/5 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="capitalize">
                    {item.kind}
                  </Badge>
                  <Badge variant="outline">inferred</Badge>
                  <Pin value={ref} />
                </div>
                <div className="flex gap-1.5">
                  <Button size="xs" disabled={busy} onClick={() => void decide(item, "confirm")}>
                    <CheckIcon /> Confirm
                  </Button>
                  <Button size="xs" variant="outline" disabled={busy} onClick={() => void decide(item, "reject")}>
                    <XIcon /> Reject
                  </Button>
                </div>
              </div>
              {isClaim ? (
                <p className="m-0 break-words font-medium">{item.claim.statement}</p>
              ) : (
                <p className="m-0 break-words font-medium">
                  {item.relationship.subject.id} → {item.relationship.predicate.replaceAll("_", " ")} →{" "}
                  {item.relationship.object.id}
                </p>
              )}
              <p className="m-0 text-xs text-muted-foreground">
                Subject: {isClaim ? item.claim.subject.id : item.relationship.subject.id} · Sources:{" "}
                {(isClaim ? item.claim.provenance : item.relationship.provenance)
                  .map((cite) => cite.locator)
                  .join(", ")}
              </p>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
