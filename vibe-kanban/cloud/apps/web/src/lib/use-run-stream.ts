import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { CONSOLE_CHANNELS } from '@vibe-kanban-cloud/contracts';
import type { ApiClient } from './api-client';
import type { Run, RunEvent } from '../types/api';

type StreamState = {
  events: RunEvent[];
  state: Run['state'] | null;
  connected: boolean;
};

/**
 * Live run events, with the gap closed.
 *
 * The socket alone is not enough: anything the cloud stored while this tab was away would simply be missing.
 * So the hook reads the ordered history first, then subscribes, then drops any live event at or below the
 * sequence it already has. What the component sees is one continuous, ordered transcript regardless of when it
 * opened or how often the connection dropped.
 */
export const useRunStream = (
  client: ApiClient,
  organizationId: string | null,
  runId: string | null,
): StreamState => {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [state, setState] = useState<Run['state'] | null>(null);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    if (!organizationId || !runId) {
      setEvents([]);
      setState(null);

      return;
    }

    let cancelled = false;
    let highestSequence = 0;

    const append = (incoming: RunEvent) => {
      if (incoming.runId !== runId || incoming.sequence <= highestSequence) {
        return;
      }

      highestSequence = incoming.sequence;
      setEvents((previous) => [...previous, incoming]);
    };

    void (async () => {
      const history = await client.listRunEvents(organizationId, runId, 0);

      if (cancelled) {
        return;
      }

      highestSequence = history.reduce(
        (highest, event) => Math.max(highest, event.sequence),
        0,
      );
      setEvents(history);

      const socket = io(`${client.baseUrl}/console`, {
        auth: { accessToken: client.accessToken },
        transports: ['websocket'],
      });

      socket.on('connect', () => {
        setConnected(true);
        socket.emit('subscribe', { organizationId, runId });
      });

      socket.on('disconnect', () => setConnected(false));
      socket.on(CONSOLE_CHANNELS.runEvent, append);
      socket.on(CONSOLE_CHANNELS.runState, (message: { runId: string; state: Run['state'] }) => {
        if (message.runId === runId) {
          setState(message.state);
        }
      });

      socketRef.current = socket;
    })();

    return () => {
      cancelled = true;
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, [client, organizationId, runId]);

  return { events, state, connected };
};
