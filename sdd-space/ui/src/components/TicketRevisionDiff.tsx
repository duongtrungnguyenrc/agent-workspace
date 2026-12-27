import { buildRevisionDiff } from "../lib/plan-history";
import type { TicketRevision } from "../types/kanban";

const lineStyles = {
  context: "bg-background",
  removed: "bg-red-500/10 text-red-800 dark:text-red-300",
  added: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
};
const markers = { context: " ", removed: "-", added: "+" };

export function TicketRevisionDiff({
  id,
  revision,
  previous,
}: {
  id: string;
  revision: TicketRevision;
  previous?: TicketRevision;
}) {
  const hunks = buildRevisionDiff(previous?.content ?? "", revision.content);
  return (
    <div id={id} className="min-w-0 overflow-hidden rounded-md border">
      <p className="m-0 bg-muted px-3 py-2 text-xs text-muted-foreground">
        {previous ? `Revision #${previous.id} → #${revision.id}` : `Initial revision #${revision.id}`}
      </p>
      {hunks.length === 0 ? (
        <p className="m-0 px-3 py-2 text-sm text-muted-foreground">No text changes.</p>
      ) : (
        <div
          role="region"
          aria-label={`Diff for revision ${revision.id}`}
          tabIndex={0}
          className="max-h-[32rem] overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2"
        >
          <table className="w-full border-collapse font-mono text-xs leading-5">
            <thead className="sr-only">
              <tr>
                <th>Old line</th>
                <th>New line</th>
                <th>Change</th>
                <th>Text</th>
              </tr>
            </thead>
            {hunks.map((hunk, index) => (
              <tbody key={index} className="border-t-4 border-muted first:border-t-0">
                {hunk.map((line) => (
                  <tr key={`${line.oldLine ?? ""}:${line.newLine ?? ""}`} className={lineStyles[line.kind]}>
                    <td className="w-px select-none border-r px-2 text-right tabular-nums">{line.oldLine}</td>
                    <td className="w-px select-none border-r px-2 text-right tabular-nums">{line.newLine}</td>
                    <td className="w-px select-none px-2" aria-label={line.kind}>
                      {markers[line.kind]}
                    </td>
                    <td className="whitespace-pre pr-3">
                      {line.text}
                      {line.noTrailingNewline && line.kind !== "context" ? (
                        <span className="block italic text-muted-foreground">\ No newline at end of file</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </div>
  );
}
