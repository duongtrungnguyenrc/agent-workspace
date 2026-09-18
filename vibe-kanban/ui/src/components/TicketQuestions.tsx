import { useMemo, useState } from "react";
import {
  CheckIcon,
  CornerDownLeftIcon,
  LoaderCircleIcon,
  MessageCircleQuestionIcon,
  SparklesIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  parseTicketQuestions,
  unansweredCount,
  type TicketQuestion,
} from "../lib/ticket-questions";
import { AssistCard } from "./AssistCard";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/**
 * The agent's questions, each answered where it is asked. An answer typed into the comment box has to be matched back
 * to a question by whoever reads it; answered here it lands under the question itself, which is where the agent looks.
 */
export function TicketQuestions({
  ticketId,
  markdown,
  onAnswer,
  onError,
}: {
  ticketId: number;
  markdown: string;
  /** Goes through the ticket's own action path, so the page refreshes the way every other ticket change does. */
  onAnswer: (
    category: string,
    position: number,
    answer: string,
  ) => Promise<void>;
  onError: (message: string) => void;
}) {
  const groups = useMemo(() => parseTicketQuestions(markdown), [markdown]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const answer = async (
    category: string,
    question: TicketQuestion,
    text: string,
  ) => {
    const value = text.trim();
    if (!value) return;
    const key = `${category}-${question.position}`;
    setBusy(key);
    try {
      await onAnswer(category, question.position, value);
      setDrafts((current) => ({ ...current, [key]: "" }));
      toast.success("Answer recorded", {
        description: "It sits under the question, where the agent reads it.",
      });
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Could not record the answer",
      );
    } finally {
      setBusy(null);
    }
  };

  if (!groups.length) return null;
  const remaining = unansweredCount(groups);

  return (
    <div className="grid gap-4">
      <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground">
        <MessageCircleQuestionIcon className="size-3.5" />
        {remaining
          ? `${remaining} question${remaining === 1 ? "" : "s"} waiting on you. Answer each one here and the agent picks it up from the ticket.`
          : "Every question has an answer."}
      </p>

      {groups.map((group) => (
        <div className="grid gap-2" key={group.category}>
          <div className="flex items-center gap-2">
            <strong className="text-xs tracking-wide uppercase">
              {group.label}
            </strong>
            {group.audience ? (
              <span className="text-[11px] text-muted-foreground">
                for {group.audience}
              </span>
            ) : null}
          </div>

          {group.questions.map((question) => {
            const key = `${group.category}-${question.position}`;
            const draft = drafts[key] || "";
            const working = busy === key;
            return (
              <div
                className={cn(
                  "rounded-xl border p-3",
                  question.answer
                    ? "bg-background/60"
                    : "border-amber-500/40 bg-background",
                )}
                key={key}
              >
                <div className="flex items-start gap-2">
                  {question.answer ? (
                    <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-amber-500 text-[10px] font-semibold text-amber-600">
                      {question.position}
                    </span>
                  )}
                  <p className="m-0 min-w-0 flex-1 text-sm leading-6 break-words">
                    {question.text}
                  </p>
                </div>

                {question.answer ? (
                  <div className="mt-2 ml-6 border-l-2 border-emerald-500/40 pl-3">
                    <p className="m-0 text-sm leading-6 whitespace-pre-wrap break-words text-foreground/85">
                      {question.answer}
                    </p>
                    {question.answeredBy ? (
                      <span className="mt-1 block text-[11px] text-muted-foreground">
                        answered by {question.answeredBy}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-2 ml-6 grid gap-2">
                    {question.options.length ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <SparklesIcon className="size-3 text-muted-foreground" />
                        {question.options.map((option) => (
                          <Button
                            key={option}
                            size="sm"
                            variant="outline"
                            className="h-7 rounded-full px-3 text-xs font-normal"
                            disabled={working}
                            onClick={() =>
                              void answer(group.category, question, option)
                            }
                          >
                            {option}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    <AssistCard
                      subjectType="question"
                      subjectId={`${ticketId}:${group.category}:${question.position}`}
                      kind="question-answer"
                      label="Draft an answer from the repository"
                      requestBody={{
                        ticketId,
                        category: group.category,
                        position: question.position,
                        question: question.text,
                      }}
                      onError={onError}
                      onAccept={(suggestion) =>
                        setDrafts((current) => ({
                          ...current,
                          [key]: String(
                            suggestion.payload.answer || suggestion.title,
                          ),
                        }))
                      }
                    />
                    <div className="flex items-end gap-2">
                      <Textarea
                        rows={1}
                        value={draft}
                        placeholder={
                          question.options.length
                            ? "Or answer in your own words"
                            : "Answer the agent"
                        }
                        aria-label={`Answer question ${question.position}`}
                        className="max-h-40 min-h-9 resize-none py-1.5 text-sm"
                        disabled={working}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [key]: event.target.value,
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            void answer(group.category, question, draft);
                          }
                        }}
                      />
                      <Button
                        size="icon"
                        className="size-8 shrink-0 rounded-full"
                        aria-label={`Send answer to question ${question.position}`}
                        disabled={working || !draft.trim()}
                        onClick={() =>
                          void answer(group.category, question, draft)
                        }
                      >
                        {working ? (
                          <LoaderCircleIcon className="size-4 animate-spin" />
                        ) : (
                          <CornerDownLeftIcon className="size-4" />
                        )}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}

      {remaining ? (
        <span className="text-[11px] text-muted-foreground">
          Enter sends, Shift+Enter adds a line. An answer cannot be edited here
          once recorded.
        </span>
      ) : null}
    </div>
  );
}
