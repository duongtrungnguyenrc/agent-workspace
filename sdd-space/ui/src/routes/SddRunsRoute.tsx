import { useNavigate, useSearch } from "@tanstack/react-router";
import { SddReviewPage } from "@/components/SddReviewPage";
import type { SddRef } from "@/lib/sdd-review";

export interface SddRunsSearch {
  run?: string;
  item?: string;
  revision?: number;
  hash?: string;
}

export function SddRunsRoute() {
  const search = useSearch({ from: "/sdd/runs" });
  const navigate = useNavigate();
  const workItem: SddRef | null =
    search.item &&
    typeof search.revision === "number" &&
    Number.isSafeInteger(search.revision) &&
    search.revision > 0 &&
    search.hash
      ? { id: search.item, revision: search.revision, contentHash: search.hash }
      : null;

  return (
    <SddReviewPage
      runId={search.run ?? null}
      workItem={workItem}
      onOpenRun={(id) =>
        void navigate({
          to: "/sdd/runs",
          search: id ? { run: id } : {},
        })
      }
    />
  );
}
