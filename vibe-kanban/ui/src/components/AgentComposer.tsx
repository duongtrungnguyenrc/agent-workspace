import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpIcon,
  ImageIcon,
  LoaderCircleIcon,
  PaperclipIcon,
  SettingsIcon,
  ShieldQuestionIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { looksLikeDiff } from "./diff-view-model";
import { DiffView } from "./DiffView";
import type { GatewayInputRequest } from "../types/gateway";
import type { ConsoleSuggestion } from "./agent-console-model";
import {
  answeredCount,
  answerSummary,
  composerQuestions,
  emptyDraft,
  OTHER,
  questionAnswers,
  questionsAnswered,
  toggleChoice,
  type QuestionDraft,
} from "./agent-questions";
import {
  activeMention,
  applyMention,
  groupMentions,
  mentionHint,
  type ActiveMention,
  type MentionItem,
} from "./agent-mentions";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Option = string | { label?: string; value?: string };

const DENY = /deny|decline|reject|cancel|no/i;
const SESSION = /session|always|remember/i;
const DRAFT_PREFIX = "vibe-kanban:agent-draft:";

function readDraft(key?: string) {
  if (!key) return "";
  try {
    return window.localStorage.getItem(DRAFT_PREFIX + key) || "";
  } catch {
    return "";
  }
}

function writeDraft(key: string | undefined, value: string) {
  if (!key) return;
  try {
    if (value) window.localStorage.setItem(DRAFT_PREFIX + key, value);
    else window.localStorage.removeItem(DRAFT_PREFIX + key);
  } catch {
    /* a private window is not a reason to lose the composer */
  }
}

function optionValue(option: Option) {
  return typeof option === "string"
    ? option
    : String(option.value || option.label || "");
}

function optionLabel(option: Option) {
  return typeof option === "string"
    ? option
    : String(option.label || option.value || "");
}

/**
 * One place to type, whatever the agent is waiting for. An approval shows what is being approved and answers with a
 * decision, a question set answers itself, and otherwise the same box sends a follow-up or starts the next run.
 */
export function AgentComposer({
  request,
  queued,
  running,
  busy,
  canStart,
  placeholder,
  suggestions = [],
  settings,
  resolveWorkspace,
  draftKey,
  insert,
  onAnswer,
  onSend,
}: {
  request?: GatewayInputRequest;
  queued: number;
  running: boolean;
  busy: boolean;
  canStart: boolean;
  placeholder: string;
  suggestions?: ConsoleSuggestion[];
  /** Session settings, opened from beside the send button rather than from somewhere else on the screen. */
  settings?: React.ReactNode;
  /** Resolved only when someone actually names a file or attaches an image, so idle consoles create nothing. */
  resolveWorkspace?: () => Promise<string | null>;
  /** Keeps what was typed but not sent, per conversation. */
  draftKey?: string;
  /**
   * Text handed to the box from elsewhere — a note written on a ticket, say. The nonce is what makes it land: the
   * same text sent twice is two deliveries, and re-rendering for any other reason is none.
   */
  insert?: { text: string; at: number } | null;
  onAnswer: (
    response: string | Record<string, unknown>,
    display: string,
  ) => void;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState(() => readDraft(draftKey));
  const [answers, setAnswers] = useState<Record<string, QuestionDraft>>({});
  const [mention, setMention] = useState<ActiveMention | null>(null);
  const [matches, setMatches] = useState<MentionItem[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [attachments, setAttachments] = useState<
    Array<{ path: string; name: string }>
  >([]);
  const [uploading, setUploading] = useState(false);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const metadata: Record<string, any> = request?.metadata || {};
  const command = String(
    metadata.command || metadata.diff || metadata.patch || "",
  );
  const options: Option[] =
    Array.isArray(metadata.options) && metadata.options.length
      ? metadata.options
      : ["allow", "deny"];
  const questions = useMemo(() => composerQuestions(metadata), [metadata]);
  const answered = answeredCount(questions, answers);
  const unanswered = !questionsAnswered(questions, answers);

  useEffect(() => {
    setText(readDraft(draftKey));
    setAttachments([]);
  }, [draftKey]);

  // Arrives in the box rather than being sent: it lands in the middle of a conversation the person can see.
  useEffect(() => {
    if (!insert?.text) return;
    setText((current) =>
      current.trim()
        ? `${current.replace(/\s+$/, "")}\n\n${insert.text}`
        : insert.text,
    );
    window.requestAnimationFrame(() => {
      const element = box.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insert?.at]);
  useEffect(() => {
    writeDraft(draftKey, text);
  }, [draftKey, text]);

  const ensureWorkspace = async () => {
    if (workspaceId) return workspaceId;
    const resolved = (await resolveWorkspace?.()) || null;
    setWorkspaceId(resolved);
    return resolved;
  };

  // A tag is only worth a round trip once the caret is actually inside one.
  useEffect(() => {
    if (!mention) {
      setMatches([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        // Skills, workflows and tickets belong to the repository and answer without one; only files need a workspace.
        const id = resolveWorkspace ? await ensureWorkspace() : null;
        const found = await api.mentions(
          mention.trigger,
          mention.term,
          id || undefined,
        );
        if (!cancelled) {
          setMatches(found);
          setHighlight(0);
        }
      } catch {
        if (!cancelled) setMatches([]);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mention, resolveWorkspace]);

  const attached = useMemo(
    () =>
      attachments.length
        ? `\n\nAttached files:\n${attachments.map((item) => `- ${item.path}`).join("\n")}`
        : "",
    [attachments],
  );

  // One short line, and only the part that is true right now.
  const hint = busy
    ? "Working…"
    : request?.kind === "text"
      ? "Enter answers the agent"
      : running
        ? "Enter sends · / tags a file, skill or workflow · $ a ticket"
        : canStart
          ? "Enter starts a run · / tags a file, skill or workflow · $ a ticket"
          : "Pick a runtime in Session settings";

  const send = (value: string) => {
    if (!value) return;
    if (request?.kind === "text") onAnswer(value, value);
    else onSend(value);
  };

  const submit = () => {
    const value = `${text.trim()}${attached}`.trim();
    if (!value) return;
    setText("");
    setAttachments([]);
    setMention(null);
    writeDraft(draftKey, "");
    send(value);
  };

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 224)}px`;
  }, [text]);

  const track = (value: string, caret: number) => {
    setText(value);
    setMention(activeMention(value, caret));
  };

  const take = (item: MentionItem) => {
    if (!mention) return;
    const caret = box.current?.selectionStart ?? text.length;
    const next = applyMention(text, caret, mention, item);
    setText(next.text);
    setMention(null);
    setMatches([]);
    window.requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const upload = async (files: File[]) => {
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (!images.length || !resolveWorkspace) return;
    setUploading(true);
    try {
      const id = await ensureWorkspace();
      if (!id) return;
      for (const file of images) {
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error("could not read the image"));
          reader.onload = () =>
            resolve(String(reader.result || "").split(",")[1] || "");
          reader.readAsDataURL(file);
        });
        const saved = await api.saveWorkspaceAttachment(id, {
          contentType: file.type,
          data,
          name: file.name,
        });
        setAttachments((current) => [
          ...current,
          { path: saved.path, name: saved.name || file.name },
        ]);
      }
    } catch {
      setAttachments((current) => current);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      className={cn(
        // Never shrinks: the conversation above it gives up room first, and the panel below caps its own height.
        "flex shrink-0 flex-col border-t",
        request && request.kind !== "text" ? "bg-amber-500/5" : "",
      )}
    >
      {request ? (
        /**
         * Bounded and scrolled on purpose. A set of four questions with described options is taller than the panel it
         * lives in, and without a ceiling it pushed the conversation off the top and the answer box out of the card.
         * The title and the action stay put; only what the agent asked scrolls.
         */
        <div className="flex max-h-[min(60vh,34rem)] min-h-0 flex-col border-b">
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3 pb-2">
            <ShieldQuestionIcon className="size-4 shrink-0 text-amber-600" />
            <strong className="text-sm">
              {request.kind === "approval"
                ? "Approval required"
                : request.kind === "questions"
                  ? "The agent needs answers"
                  : "The agent is waiting for you"}
            </strong>
            {questions.length > 1 ? (
              <Badge tone={unanswered ? "amber" : "emerald"}>
                {answered} of {questions.length} answered
              </Badge>
            ) : null}
            {queued > 1 ? (
              <Badge tone="neutral">{queued - 1} more queued</Badge>
            ) : null}
            {request.sensitive ? <Badge tone="rose">sensitive</Badge> : null}
          </div>

          <div className="grid min-h-0 flex-1 gap-2 overflow-y-auto px-4 pb-3">
            <p className="m-0 text-sm leading-6 break-words whitespace-pre-wrap text-foreground/85">
              {request.prompt}
            </p>
            {command ? (
              looksLikeDiff(command) ? (
                <DiffView diff={command} className="max-h-72 overflow-auto" />
              ) : (
                <pre className="m-0 max-h-48 overflow-auto rounded-lg border bg-zinc-950 p-3 font-mono text-[11px] leading-5 text-zinc-100 dark:bg-black">
                  {command}
                </pre>
              )
            ) : null}
            {request.kind === "questions" ? (
              <div className="grid gap-3">
                {questions.map((question, index) => {
                  const draft = answers[question.id] || emptyDraft;
                  const writing =
                    !question.options.length || draft.picked.includes(OTHER);
                  const set = (next: QuestionDraft) =>
                    setAnswers((current) => ({
                      ...current,
                      [question.id]: next,
                    }));
                  return (
                    <div className="grid gap-1.5" key={question.id}>
                      <p className="m-0 text-xs break-words text-foreground/85">
                        {questions.length > 1 ? (
                          <span className="mr-1.5 text-muted-foreground tabular-nums">
                            {index + 1}.
                          </span>
                        ) : null}
                        {question.header ? (
                          <span className="mr-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px] tracking-wide text-muted-foreground uppercase">
                            {question.header}
                          </span>
                        ) : null}
                        {question.question}
                        {question.multiSelect ? (
                          <span className="ml-1.5 text-[11px] text-muted-foreground">
                            (choose any)
                          </span>
                        ) : null}
                      </p>
                      {question.options.length ? (
                        <div className="grid gap-1">
                          {question.options.map((option) => {
                            const chosen = draft.picked.includes(option.label);
                            return (
                              <button
                                key={option.label}
                                type="button"
                                aria-pressed={chosen}
                                disabled={busy}
                                className={cn(
                                  "grid w-full gap-0.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                                  chosen
                                    ? "border-primary/60 bg-primary/10"
                                    : "border-input hover:bg-accent/60",
                                )}
                                onClick={() =>
                                  set(
                                    toggleChoice(question, draft, option.label),
                                  )
                                }
                              >
                                <span className="text-xs font-medium break-words">
                                  {option.label}
                                </span>
                                {option.description ? (
                                  <span className="text-[11px] leading-4 break-words text-muted-foreground">
                                    {option.description}
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                          {question.allowOther ? (
                            <button
                              type="button"
                              aria-pressed={draft.picked.includes(OTHER)}
                              disabled={busy}
                              className={cn(
                                "w-full rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
                                draft.picked.includes(OTHER)
                                  ? "border-primary/60 bg-primary/10"
                                  : "border-input hover:bg-accent/60",
                              )}
                              onClick={() =>
                                set(toggleChoice(question, draft, OTHER))
                              }
                            >
                              Something else…
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      {writing ? (
                        <Input
                          autoFocus={Boolean(question.options.length)}
                          type={question.sensitive ? "password" : "text"}
                          placeholder="Your answer"
                          aria-label={question.question}
                          value={draft.other}
                          disabled={busy}
                          onChange={(event) =>
                            set({ ...draft, other: event.target.value })
                          }
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* The way out stays on screen however long the question set is. */}
          {request.kind === "approval" ? (
            <div className="flex shrink-0 flex-wrap gap-2 border-t bg-background/80 px-4 py-2.5">
              {options.map((option) => {
                const value = optionValue(option);
                const denied = DENY.test(value);
                return (
                  <Button
                    key={value}
                    size="sm"
                    variant={
                      denied
                        ? "outline"
                        : SESSION.test(value)
                          ? "secondary"
                          : "default"
                    }
                    disabled={busy}
                    onClick={() =>
                      onAnswer(
                        {
                          decision: value,
                          behavior: denied ? "deny" : "allow",
                        },
                        optionLabel(option),
                      )
                    }
                  >
                    {optionLabel(option)}
                  </Button>
                );
              })}
            </div>
          ) : null}
          {request.kind === "questions" ? (
            <div className="flex shrink-0 items-center gap-2 border-t bg-background/80 px-4 py-2.5">
              <Button
                size="sm"
                disabled={busy || unanswered}
                onClick={() => {
                  onAnswer(
                    { answers: questionAnswers(questions, answers) },
                    answerSummary(questions, answers),
                  );
                  setAnswers({});
                }}
              >
                Submit answers
              </Button>
              {unanswered ? (
                <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                  {questions.length - answered} still to answer
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="p-3">
        <div
          className={cn(
            "relative grid gap-2 rounded-2xl border bg-background p-2 transition-colors",
            focused
              ? "border-primary/60 ring-2 ring-primary/15"
              : "border-input",
          )}
        >
          {mention && matches.length ? (
            <div
              role="listbox"
              aria-label="Tag something in the workspace"
              className="absolute bottom-full left-0 z-20 mb-2 max-h-72 w-[min(32rem,100%)] overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg"
            >
              <p className="m-0 px-2 py-1 text-[10px] tracking-wide text-muted-foreground uppercase">
                {mentionHint(mention.trigger)}
              </p>
              {groupMentions(matches).map((group) => (
                <div key={group.kind}>
                  <p className="m-0 px-2 pt-1 text-[10px] tracking-wide text-muted-foreground/80 uppercase">
                    {group.kind}
                  </p>
                  {group.items.map((item) => {
                    const index = matches.indexOf(item);
                    return (
                      <button
                        key={`${item.kind}:${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={index === highlight}
                        className={cn(
                          "flex w-full items-baseline gap-2 rounded-lg px-2 py-1 text-left",
                          index === highlight
                            ? "bg-accent text-accent-foreground"
                            : "hover:bg-accent/60",
                        )}
                        onMouseEnter={() => setHighlight(index)}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          take(item);
                        }}
                      >
                        <span className="shrink-0 font-mono text-xs">
                          {item.label}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                          {item.hint}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : null}

          {suggestions.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {suggestions.map((suggestion) => (
                <Button
                  key={suggestion.id}
                  size="sm"
                  variant={suggestion.recommended ? "default" : "outline"}
                  className="h-7 max-w-full rounded-full px-3 text-xs font-normal"
                  disabled={busy || (!running && !canStart && !request)}
                  title={
                    suggestion.recommended
                      ? `${suggestion.value} (recommended)`
                      : suggestion.value
                  }
                  onClick={() => send(suggestion.value)}
                >
                  {suggestion.recommended ? (
                    <SparklesIcon className="size-3" />
                  ) : null}
                  <span className="truncate">{suggestion.label}</span>
                </Button>
              ))}
            </div>
          ) : null}

          {attachments.length ? (
            <div className="flex flex-wrap gap-1.5">
              {attachments.map((item) => (
                <span
                  key={item.path}
                  className="flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px]"
                >
                  <ImageIcon className="size-3" />
                  <span className="max-w-40 truncate">{item.name}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.name}`}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      setAttachments((current) =>
                        current.filter((entry) => entry.path !== item.path),
                      )
                    }
                  >
                    <XIcon className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <Textarea
            ref={box}
            rows={1}
            value={text}
            placeholder={placeholder}
            aria-label="Message the agent"
            className="max-h-56 min-h-9 resize-none border-0 bg-transparent px-2 py-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent"
            disabled={busy || (!running && !canStart && !request)}
            onFocus={() => setFocused(true)}
            onChange={(event) =>
              track(
                event.target.value,
                event.target.selectionStart ?? event.target.value.length,
              )
            }
            onBlur={() => {
              setFocused(false);
              setMention(null);
            }}
            onPaste={(event) => {
              const files = [...(event.clipboardData?.files || [])].filter(
                (file) => file.type.startsWith("image/"),
              );
              if (!files.length || !resolveWorkspace) return;
              event.preventDefault();
              void upload(files);
            }}
            onKeyDown={(event) => {
              if (mention && matches.length) {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setHighlight((value) => (value + 1) % matches.length);
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlight(
                    (value) => (value - 1 + matches.length) % matches.length,
                  );
                  return;
                }
                if (event.key === "Enter" || event.key === "Tab") {
                  event.preventDefault();
                  take(matches[highlight]);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setMention(null);
                  return;
                }
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
          />

          <div className="flex items-center gap-1">
            {resolveWorkspace ? (
              <>
                <input
                  ref={picker}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(event) => {
                    void upload([...(event.target.files || [])]);
                    event.target.value = "";
                  }}
                />
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground"
                  aria-label="Attach an image"
                  disabled={busy || uploading}
                  onClick={() => picker.current?.click()}
                >
                  {uploading ? (
                    <LoaderCircleIcon className="size-4 animate-spin" />
                  ) : (
                    <PaperclipIcon className="size-4" />
                  )}
                </Button>
              </>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
              {hint}
            </span>
            {settings ? (
              <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
                <PopoverTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-7 text-muted-foreground"
                    aria-label="Session settings"
                  >
                    <SettingsIcon className="size-4" />
                  </Button>
                </PopoverTrigger>
                {/*
                 * Portalled, so the panel is not clipped by the card it opens inside, and bounded by the room Radix
                 * measured rather than by a guess: at panel width the old fixed 24rem was wider than the panel itself.
                 */}
                <PopoverContent
                  side="top"
                  align="end"
                  className="max-h-(--radix-popover-content-available-height) w-[min(24rem,calc(100vw-2rem))] overflow-y-auto p-3"
                >
                  {settings}
                </PopoverContent>
              </Popover>
            ) : null}
            <Button
              size="icon"
              className="size-7 rounded-full"
              aria-label="Send"
              disabled={busy || (!text.trim() && !attachments.length)}
              onClick={submit}
            >
              {busy ? (
                <LoaderCircleIcon className="size-4 animate-spin" />
              ) : (
                <ArrowUpIcon className="size-4" />
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
