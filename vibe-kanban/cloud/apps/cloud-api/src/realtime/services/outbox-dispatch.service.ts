import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { OutboxRepository } from '../../outbox/repositories/outbox.repository';
import { ConsoleGateway } from '../gateways/console.gateway';
import { RealtimeRegistryService } from './realtime-registry.service';

const BATCH_SIZE = 100;
const STALE_CLAIM_SECONDS = 60;
const BASE_BACKOFF_SECONDS = 2;
const MAX_BACKOFF_SECONDS = 60;

/**
 * Drains the outbox onto sockets.
 *
 * This is the only component that turns a committed decision into a message somebody receives. Keeping it
 * separate from the services that make those decisions buys two things: a service never has to care whether
 * anyone is listening, and a delivery that fails is retried from durable state rather than lost with the
 * request that produced it.
 *
 * Multi-replica note: room messages are emitted through this process's Socket.IO server, so a deployment with
 * more than one replica needs the Socket.IO Redis adapter for browsers to see events committed elsewhere.
 * Device messages need no such thing, because a device is claimed only by the replica holding its socket.
 */
@Injectable()
export class OutboxDispatchService implements OnModuleDestroy {
  private readonly logger = new Logger(OutboxDispatchService.name);

  private readonly workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;

  private draining = false;

  private stopped = false;

  constructor(
    private readonly outboxRepository: OutboxRepository,
    private readonly registry: RealtimeRegistryService,
    private readonly consoleGateway: ConsoleGateway,
  ) {}

  onModuleDestroy(): void {
    this.stopped = true;
  }

  @Interval(500)
  async drain(): Promise<void> {
    // One drain at a time per process. Overlapping passes would not corrupt anything — the claim is atomic —
    // but they would multiply database round trips for no gain.
    if (this.draining || this.stopped) {
      return;
    }

    this.draining = true;

    try {
      const messages = await this.outboxRepository.claim(
        this.workerId,
        BATCH_SIZE,
        this.registry.connectedDeviceIds(),
      );

      const delivered: string[] = [];

      for (const message of messages) {
        try {
          if (message.targetKind === 'device') {
            const socket = message.targetDeviceId
              ? this.registry.get(message.targetDeviceId)
              : undefined;

            if (!socket) {
              // The device dropped between the claim and now. Releasing returns the message to the queue so it
              // is delivered when the device comes back, rather than being marked sent to nobody.
              await this.release(message.id, message.attempts, 'device is no longer connected');
              continue;
            }

            socket.emit(message.channel, message.payload);
          } else if (message.room) {
            this.consoleGateway.server?.to(message.room).emit(message.channel, message.payload);
          }

          delivered.push(message.id);
        } catch (error) {
          await this.release(
            message.id,
            message.attempts,
            error instanceof Error ? error.message : String(error),
          );
        }
      }

      await this.outboxRepository.markDispatched(delivered);
    } catch (error) {
      this.logger.error(
        'outbox drain failed',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.draining = false;
    }
  }

  /** Reclaims rows a replica claimed and then died holding. */
  @Interval(30_000)
  async reclaim(): Promise<void> {
    if (this.stopped) {
      return;
    }

    try {
      const reclaimed = await this.outboxRepository.reclaimStale(STALE_CLAIM_SECONDS);

      if (reclaimed > 0) {
        this.logger.warn(`reclaimed ${reclaimed} stale outbox message(s)`);
      }
    } catch (error) {
      this.logger.error(
        'outbox reclaim failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private release(id: string, attempts: number, reason: string): Promise<void> {
    const backoff = Math.min(BASE_BACKOFF_SECONDS * 2 ** attempts, MAX_BACKOFF_SECONDS);

    return this.outboxRepository.release(id, reason, backoff);
  }
}
