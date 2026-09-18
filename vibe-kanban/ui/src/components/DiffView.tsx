import { useMemo } from "react";
import {
  parseUnifiedDiff,
  type DiffFile,
  type DiffLine,
} from "./diff-view-model";
import { cn } from "@/lib/utils";

// A generated patch can run to thousands of hunks, and an approval only needs enough of it to decide.
const MAX_HUNKS = 60;

// Written out rather than composed, because Tailwind only emits classes it can see in the source.
const LINE_TONE: Record<DiffLine["kind"], string> = {
  added: "bg-emerald-500/10 text-emerald-900 dark:text-emerald-200",
  removed: "bg-rose-500/10 text-rose-900 dark:text-rose-200",
  context: "text-foreground",
  meta: "text-muted-foreground",
};

const SIGN: Record<DiffLine["kind"], string> = {
  added: "+",
  removed: "-",
  context: " ",
  meta: " ",
};

function Gutter({
  oldLine,
  newLine,
}: {
  oldLine: number | null;
  newLine: number | null;
}) {
  return (
    <span className="flex shrink-0 select-none text-right text-muted-foreground/70 tabular-nums">
      <span className="w-12 px-1.5">{oldLine ?? ""}</span>
      <span className="w-12 px-1.5">{newLine ?? ""}</span>
    </span>
  );
}

function Row({ line }: { line: DiffLine }) {
  return (
    <div className={cn("flex min-w-full", LINE_TONE[line.kind])}>
      <Gutter oldLine={line.oldLine} newLine={line.newLine} />
      <span className="whitespace-pre pr-3 pl-1">{`${SIGN[line.kind]}${line.text}`}</span>
    </div>
  );
}

function FileBlock({ file }: { file: DiffFile }) {
  const hunks = file.hunks.slice(0, MAX_HUNKS);
  const hidden = file.hunks.length - hunks.length;
  return (
    <div className="overflow-hidden rounded-lg border">
      {file.path || file.oldPath ? (
        <div className="flex items-center gap-3 border-b bg-muted/40 px-3 py-1.5 text-xs">
          <span
            className="min-w-0 flex-1 truncate font-mono"
            title={
              file.oldPath && file.oldPath !== file.path
                ? `${file.oldPath} → ${file.path}`
                : file.path
            }
          >
            {file.oldPath && file.oldPath !== file.path
              ? `${file.oldPath} → ${file.path}`
              : file.path}
          </span>
          {file.added ? (
            <span className="shrink-0 tabular-nums text-emerald-700 dark:text-emerald-400">
              +{file.added}
            </span>
          ) : null}
          {file.removed ? (
            <span className="shrink-0 tabular-nums text-rose-700 dark:text-rose-400">
              -{file.removed}
            </span>
          ) : null}
        </div>
      ) : null}
      {file.binary ? (
        <div className="px-3 py-2 text-xs text-muted-foreground">
          Binary file — contents not shown.
        </div>
      ) : (
        <div className="overflow-x-auto font-mono text-[11px] leading-5">
          <div className="w-max min-w-full">
            {hunks.map((hunk, hunkIndex) => (
              <div key={`${hunk.header}-${hunkIndex}`}>
                <div className="flex min-w-full bg-muted/60 text-muted-foreground">
                  <span className="whitespace-pre px-3">{hunk.header}</span>
                </div>
                {hunk.lines.map((line, lineIndex) => (
                  <Row key={lineIndex} line={line} />
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      {hidden > 0 ? (
        <div className="border-t px-3 py-1.5 text-xs text-muted-foreground">
          {hidden} more {hidden === 1 ? "hunk" : "hunks"} hidden.
        </div>
      ) : null}
    </div>
  );
}

/** Renders an approval's patch the way a review does, so a change can be judged before it is accepted. */
export function DiffView({
  diff,
  className,
}: {
  diff: string;
  className?: string;
}) {
  const files = useMemo(() => parseUnifiedDiff(diff), [diff]);

  // Anything the parser could not claim is still the user's to read, so it is shown untouched.
  if (!files.length) {
    return (
      <pre
        className={cn(
          "m-0 overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-[11px] leading-5 whitespace-pre",
          className,
        )}
      >
        {diff}
      </pre>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      {files.map((file, index) => (
        <FileBlock key={`${file.path}-${index}`} file={file} />
      ))}
    </div>
  );
}
