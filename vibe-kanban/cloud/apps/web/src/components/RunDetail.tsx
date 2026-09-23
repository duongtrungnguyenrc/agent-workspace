import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Muted, Panel, Row } from './Primitives';
import { describeEvent, shortTime, STATE_TONE } from '../lib/format';
import { useRunStream } from '../lib/use-run-stream';
import type { ApiClient } from '../lib/api-client';
import type { Run, RunQuestion } from '../types/api';

export const RunDetail = ({
  client,
  organizationId,
  run,
  onBack,
}: {
  client: ApiClient;
  organizationId: string;
  run: Run;
  onBack: () => void;
}) => {
  const { events, state, connected } = useRunStream(client, organizationId, run.id);
  const [questions, setQuestions] = useState<RunQuestion[]>([]);
  const [answer, setAnswer] = useState('');
  const transcriptRef = useRef<HTMLDivElement | null>(null);

  const currentState = state ?? run.state;

  // Open questions come from the projection rather than from the event stream, so a tab that joined late still
  // sees that the run is waiting on somebody.
  useEffect(() => {
    void client.listRunQuestions(organizationId, run.id).then(setQuestions);
  }, [client, organizationId, run.id, events.length]);

  useEffect(() => {
    const element = transcriptRef.current;

    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [events.length]);

  const transcript = useMemo(
    () =>
      events.map((event) => ({
        key: `${event.sequence}`,
        time: shortTime(event.emittedAt),
        text: describeEvent(event),
        inline: event.kind === 'output.delta',
      })),
    [events],
  );

  const submitAnswer = async () => {
    const question = questions[0];

    if (!question || !answer.trim()) {
      return;
    }

    await client.answerRun(organizationId, run.id, question.requestId, answer);
    setAnswer('');
    setQuestions(await client.listRunQuestions(organizationId, run.id));
  };

  return (
    <div className="flex flex-col gap-4">
      <Panel
        title="Run"
        action={
          <div className="flex items-center gap-2">
            <Muted>{connected ? 'live' : 'reconnecting'}</Muted>
            <Button onClick={onBack}>Back</Button>
          </div>
        }
      >
        <Row>
          <Muted>State</Muted>
          <span className={`text-sm font-medium ${STATE_TONE[currentState] ?? ''}`}>
            {currentState}
          </span>
        </Row>
        <Row>
          <Muted>Runtime</Muted>
          <span className="text-sm">{run.runtime}</span>
        </Row>
        <Row>
          <Muted>Authority</Muted>
          <span className="text-sm">
            {run.permission.mode} · network {run.permission.network}
            {run.permission.secrets ? ' · secrets' : ''}
          </span>
        </Row>
        <Row>
          <Muted>Device</Muted>
          <span className="text-sm">{run.deviceId ?? 'not yet assigned'}</span>
        </Row>
        {run.lastError ? (
          <Row>
            <Muted>Last error</Muted>
            <span className="text-sm text-rose-600">
              {run.lastError.code}: {run.lastError.message}
            </span>
          </Row>
        ) : null}
        <div className="mt-3 flex justify-end">
          <Button
            variant="danger"
            onClick={() => void client.cancelRun(organizationId, run.id, 'cancelled from the console')}
            disabled={['completed', 'failed', 'cancelled'].includes(currentState)}
          >
            Cancel run
          </Button>
        </div>
      </Panel>

      {questions.length > 0 ? (
        <Panel title="The agent is waiting on you">
          <p className="mb-2 text-sm">{questions[0].prompt || '(the prompt was not stored)'}</p>
          <div className="flex gap-2">
            <input
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              placeholder="Your answer"
              className="flex-1 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--color-accent)]"
            />
            <Button variant="primary" onClick={() => void submitAnswer()}>
              Send
            </Button>
          </div>
        </Panel>
      ) : null}

      <Panel title="Transcript">
        <div
          ref={transcriptRef}
          className="max-h-[420px] overflow-y-auto rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] p-3 font-mono text-xs leading-relaxed"
        >
          {transcript.length === 0 ? (
            <Empty>No events yet.</Empty>
          ) : (
            transcript.map((line) => (
              <div key={line.key} className={line.inline ? 'whitespace-pre-wrap' : 'text-[var(--color-muted)]'}>
                {line.inline ? line.text : `${line.time} ${line.text}`}
              </div>
            ))
          )}
        </div>
      </Panel>
    </div>
  );
};
