import { useState } from "react";
import { LoaderCircleIcon, PlusIcon, SparklesIcon } from "lucide-react";
import { api } from "../lib/api";
import type { TicketKind, TicketListItem, TicketType } from "../types/kanban";
import { formatKind, formatType, ticketCode } from "../lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";

interface TicketComposerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  types: TicketType[];
  kinds: TicketKind[];
  tickets: TicketListItem[];
  onCreate: (data: Record<string, FormDataEntryValue>) => Promise<void>;
}

const NONE = "__none__";

export function eligibleParents(
  type: TicketType,
  tickets: TicketListItem[],
  excludeId?: number,
) {
  if (type === "feature")
    return tickets.filter(
      (ticket) => ticket.type === "group" && ticket.id !== excludeId,
    );
  if (type === "task")
    return tickets.filter(
      (ticket) =>
        ["group", "feature"].includes(ticket.type) && ticket.id !== excludeId,
    );
  return [];
}

export function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`grid min-w-0 gap-1.5 ${className || ""}`}>
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

export function TicketComposer({
  open,
  onOpenChange,
  types,
  kinds,
  tickets,
  onCreate,
}: TicketComposerProps) {
  const [type, setType] = useState<TicketType>("group");
  const [parentId, setParentId] = useState(NONE);
  const [kind, setKind] = useState(NONE);
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState("");
  /**
   * The fields a draft writes into are held here rather than left to the DOM: the execution plan only exists while the
   * type is a task, so writing into it as the type changed wrote into a field that had not been rendered yet.
   */
  const [drafted, setDrafted] = useState({
    title: "",
    raw_requirement: "",
    specification: "",
    execution_plan: "",
  });
  const parents = eligibleParents(type, tickets);

  const field = (name: keyof typeof drafted) => ({
    value: drafted[name],
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => setDrafted((current) => ({ ...current, [name]: event.target.value })),
  });

  /**
   * Fills the form in from a sentence. It writes into the fields rather than creating anything, so what gets created
   * is still whatever was reviewed and submitted — edits, deletions and all.
   */
  const draft = async () => {
    const said = request.trim();
    if (!said || drafting) return;
    setDrafting(true);
    setDraftError("");
    try {
      const draft = await api.draftTicket({
        request: said,
        types,
        kinds,
      });
      if (types.includes(draft.type as TicketType)) {
        setType(draft.type as TicketType);
        setParentId(NONE);
      }
      setKind(
        draft.kind && kinds.includes(draft.kind as TicketKind)
          ? draft.kind
          : NONE,
      );
      setDrafted({
        title: draft.title,
        raw_requirement: draft.raw_requirement || said,
        specification: draft.specification,
        execution_plan: draft.execution_plan,
      });
    } catch (error) {
      setDraftError(
        error instanceof Error
          ? error.message
          : "the workspace could not draft this one",
      );
    } finally {
      setDrafting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto sm:max-w-2xl"
      >
        <SheetHeader>
          <SheetTitle>New ticket</SheetTitle>
          <SheetDescription>
            Capture a group, feature, or task with its source context. Task
            execution plans use top-level checklist items.
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-2 px-4 pb-4">
          <Field label="Describe it and let the workspace draft the rest">
            <div className="grid gap-2">
              <Textarea
                rows={2}
                value={request}
                placeholder="The CSV export times out for accounts with more than 50k rows"
                disabled={drafting || busy}
                onChange={(event) => setRequest(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    (event.metaKey || event.ctrlKey) &&
                    event.key === "Enter"
                  ) {
                    event.preventDefault();
                    void draft();
                  }
                }}
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!request.trim() || drafting || busy}
                  onClick={() => void draft()}
                >
                  {drafting ? (
                    <LoaderCircleIcon className="animate-spin" />
                  ) : (
                    <SparklesIcon />
                  )}
                  {drafting ? "Drafting…" : "Draft the ticket"}
                </Button>
                <span className="min-w-0 flex-1 text-[11px] text-muted-foreground">
                  {draftError ||
                    "It fills the fields below in. Nothing is created until you submit."}
                </span>
              </div>
            </div>
          </Field>
        </div>
        <form
          className="grid gap-4 px-4 pb-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const formElement = event.currentTarget;
            const data = Object.fromEntries(
              new FormData(formElement).entries(),
            );
            data.type = type;
            if (parentId !== NONE) data.parent_id = parentId;
            else delete data.parent_id;
            if (kind !== NONE) data.kind = kind;
            else delete data.kind;
            setBusy(true);
            try {
              await onCreate(data);
              formElement.reset();
              setType("group");
              setParentId(NONE);
              setKind(NONE);
              setRequest("");
              setDraftError("");
              setDrafted({
                title: "",
                raw_requirement: "",
                specification: "",
                execution_plan: "",
              });
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Title">
            <Input
              name="title"
              required
              autoFocus
              placeholder="Verb + noun, e.g. Approve Order"
              {...field("title")}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Type">
              <Select
                value={type}
                onValueChange={(value) => {
                  setType(value as TicketType);
                  setParentId(NONE);
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {types.map((item) => (
                    <SelectItem key={item} value={item}>
                      {formatType(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Kind">
              <Select value={kind} onValueChange={setKind}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>
                    {type === "task" ? "Auto-detect" : "None"}
                  </SelectItem>
                  {kinds.map((item) => (
                    <SelectItem key={item} value={item}>
                      {formatKind(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Parent">
              <Select
                value={parentId}
                onValueChange={setParentId}
                disabled={type === "group"}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>None</SelectItem>
                  {parents.map((ticket) => (
                    <SelectItem key={ticket.id} value={String(ticket.id)}>
                      {ticketCode(ticket)} · {ticket.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field label="Raw requirement">
            <Textarea
              name="raw_requirement"
              rows={3}
              placeholder="Paste the original request or note"
              {...field("raw_requirement")}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Source type">
              <Input name="source_type" placeholder="jira, linear, github" />
            </Field>
            <Field label="Source id">
              <Input name="source_id" placeholder="PROJ-123" />
            </Field>
            <Field label="Source URL">
              <Input name="source_url" placeholder="https://" />
            </Field>
          </div>
          <Field label="Source snapshot">
            <Textarea name="source_snapshot" rows={4} />
          </Field>
          <Field label="Source evidence (JSON)">
            <Textarea
              name="source_evidence"
              rows={3}
              className="font-mono text-xs"
              placeholder='[{"type":"image","url":"https://…","label":"Screenshot"}]'
            />
          </Field>
          <Field label="Specification">
            <Textarea
              name="specification"
              rows={8}
              placeholder="Markdown"
              {...field("specification")}
            />
          </Field>
          {type === "task" ? (
            <Field label="Execution plan">
              <Textarea
                name="execution_plan"
                rows={8}
                className="font-mono text-xs"
                {...field("execution_plan")}
                placeholder={
                  "# Execution Plan\n\n- [ ] Inspect affected scope\n- [ ] Implement change\n- [ ] Verify behavior"
                }
              />
            </Field>
          ) : null}
          <SheetFooter className="flex-row justify-end px-0">
            <Button type="submit" disabled={busy}>
              <PlusIcon /> Create ticket
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
