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
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Option = string | { label?: string; value?: string };

const DENY = /deny|decline|reject|cancel|no/i;
const SESSION = /session|always|remember/i;
// What the caret is sitting in when someone is naming a file: an @ that starts a word, and no whitespace after it.
const MENTION = /(^|\s)@([^\s@]*)$/;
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
  onAnswer: (
    response: string | Record<string, unknown>,
    display: string,
  ) => void;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState(() => readDraft(draftKey));
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [mention, setMention] = useState<{
    term: string;
    start: number;
  } | null>(null);
  const [matches, setMatches] = useState<string[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [attachments, setAttachments] = useState<
    Array<{ path: string; name: string }>
  >([]);
  const [uploading, setUploading] = useState(false);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsPanel = useRef<HTMLDivElement | null>(null);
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
  const questions: Array<{
    id?: string;
    header?: string;
    question?: string;
    options?: Option[];
  }> = Array.isArray(metadata.questions) ? metadata.questions : [];
  const unanswered = questions.some(
    (question, index) => !answers[question.id || String(index)]?.trim(),
  );

  useEffect(() => {
    setText(readDraft(draftKey));
    setAttachments([]);
  }, [draftKey]);
  useEffect(() => {
    writeDraft(draftKey, text);
  }, [draftKey, text]);

  const ensureWorkspace = async () => {
    if (workspaceId) return workspaceId;
    const resolved = (await resolveWorkspace?.()) || null;
    setWorkspaceId(resolved);
    return resolved;
  };

  // A mention is only worth a round trip once the caret is actually inside one.
  useEffect(() => {
    if (!mention || !resolveWorkspace) {
      setMatches([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const id = await ensureWorkspace();
        if (!id) return;
        const found = await api.workspaceFiles(id, mention.term);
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
        ? "Enter sends to the running agent"
        : canStart
          ? resolveWorkspace
            ? "Enter starts a run · @ names a file"
            : "Enter starts a run"
          : "Pick a runtime in Session settings";

  useEffect(() => {
    if (!settingsOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      // Selects render their list in a portal, so a click on an option is not inside the panel.
      if (
        settingsPanel.current?.contains(target) ||
        (target as HTMLElement)?.closest?.(
          "[data-slot='select-content'], [role='listbox']",
        )
      )
        return;
      setSettingsOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsOpen]);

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
    const match = MENTION.exec(value.slice(0, caret));
    if (!match || !resolveWorkspace) {
      setMention(null);
      return;
    }
    setMention({ term: match[2], start: caret - match[2].length - 1 });
  };

  const applyMention = (path: string) => {
    if (!mention) return;
    const caret = box.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, mention.start)}@${path} ${text.slice(caret)}`;
    setText(next);
    setMention(null);
    setMatches([]);
    window.requestAnimationFrame(() => {
      const position = mention.start + path.length + 2;
      box.current?.focus();
      box.current?.setSelectionRange(position, position);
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
        "border-t",
        request && request.kind !== "text" ? "bg-amber-500/5" : "",
      )}
    >
      {request ? (
        <div className="grid gap-2 border-b px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldQuestionIcon className="size-4 text-amber-600" />
            <strong className="text-sm">
              {request.kind === "approval"
                ? "Approval required"
                : request.kind === "questions"
                  ? "The agent needs answers"
                  : "The agent is waiting for you"}
            </strong>
            {queued > 1 ? (
              <Badge tone="neutral">{queued - 1} more queued</Badge>
            ) : null}
            {request.sensitive ? <Badge tone="rose">sensitive</Badge> : null}
          </div>
          <p className="m-0 text-sm leading-6 text-foreground/85 whitespace-pre-wrap break-words">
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
          {request.kind === "approval" ? (
            <div className="flex flex-wrap gap-2">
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
            <div className="grid gap-3">
              {questions.map((question, index) => {
                const id = question.id || String(index);
                const choices = Array.isArray(question.options)
                  ? question.options
                  : [];
                return (
                  <label
                    className="grid gap-1 text-xs text-muted-foreground"
                    key={id}
                  >
                    <span>
                      {question.header ? `${question.header}: ` : ""}
                      {question.question || `Question ${index + 1}`}
                    </span>
                    {choices.length ? (
                      <Select
                        value={answers[id] || ""}
                        onValueChange={(value) =>
                          setAnswers((current) => ({ ...current, [id]: value }))
                        }
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Choose an answer" />
                        </SelectTrigger>
                        <SelectContent>
                          {choices.map((choice) => (
                            <SelectItem
                              key={optionValue(choice)}
                              value={optionLabel(choice)}
                            >
                              {optionLabel(choice)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={answers[id] || ""}
                        onChange={(event) =>
                          setAnswers((current) => ({
                            ...current,
                            [id]: event.target.value,
                          }))
                        }
                      />
                    )}
                  </label>
                );
              })}
              <Button
                size="sm"
                className="justify-self-start"
                disabled={busy || unanswered}
                onClick={() => {
                  onAnswer({ answers }, "Answered the agent's questions");
                  setAnswers({});
                }}
              >
                Submit answers
              </Button>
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
            <div className="absolute bottom-full left-0 z-20 mb-2 max-h-56 w-[min(28rem,100%)] overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg">
              {matches.map((path, index) => (
                <button
                  key={path}
                  type="button"
                  className={cn(
                    "block w-full truncate rounded-lg px-2 py-1 text-left font-mono text-xs",
                    index === highlight
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-accent/60",
                  )}
                  onMouseEnter={() => setHighlight(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applyMention(path);
                  }}
                >
                  {path}
                </button>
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
                  applyMention(matches[highlight]);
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
              <div className="relative" ref={settingsPanel}>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground"
                  aria-label="Session settings"
                  aria-expanded={settingsOpen}
                  onClick={() => setSettingsOpen((value) => !value)}
                >
                  <SettingsIcon className="size-4" />
                </Button>
                {settingsOpen ? (
                  <div className="absolute right-0 bottom-full z-30 mb-2 max-h-[min(28rem,60vh)] w-[min(24rem,calc(100vw-3rem))] overflow-y-auto rounded-xl border bg-popover p-3 shadow-lg">
                    {settings}
                  </div>
                ) : null}
              </div>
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
