import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { DEVICE_CHANNELS, protocolError } from '@vibe-kanban-cloud/contracts';
import type {
  CommandAcknowledgement,
  DeviceEventBatch,
  DeviceHello,
} from '@vibe-kanban-cloud/contracts';
import { RunIngestService } from '../../runs/services/run-ingest.service';
import { DeviceSessionService } from '../services/device-session.service';
import { RealtimeRegistryService } from '../services/realtime-registry.service';
import type { DeviceSocket } from '../types/device-socket.type';

/**
 * The device plane.
 *
 * Devices dial out to this namespace and never listen on a port of their own, which is the property that lets
 * the cloud reach a laptop behind a home router without asking anyone to open one. A connection is useless until
 * the handshake completes: until then the only message handled is `session.hello`, and every other one is
 * refused.
 */
@WebSocketGateway({ namespace: '/devices' })
export class DeviceGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(DeviceGateway.name);

  constructor(
    private readonly deviceSessionService: DeviceSessionService,
    private readonly ingestService: RunIngestService,
    private readonly registry: RealtimeRegistryService,
  ) {}

  async handleConnection(socket: DeviceSocket): Promise<void> {
    const token = String(
      (socket.handshake.auth as Record<string, unknown>)?.deviceToken ?? '',
    );
    const device = token ? await this.deviceSessionService.authenticate(token) : null;

    if (!device) {
      socket.emit('session.error', protocolError('device_unknown', 'device credential is not valid'));
      socket.disconnect(true);

      return;
    }

    const challenge = this.deviceSessionService.issueChallenge();

    socket.data = {
      deviceId: device.id,
      organizationId: device.organizationId,
      sessionId: null,
      challengeNonce: challenge.nonce,
      challengeExpiresAt: challenge.expiresAtMs,
      authenticated: false,
      capabilities: [],
    };

    socket.emit(DEVICE_CHANNELS.challenge, {
      nonce: challenge.nonce,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
    });
  }

  @SubscribeMessage(DEVICE_CHANNELS.hello)
  async handleHello(
    @ConnectedSocket() socket: DeviceSocket,
    @MessageBody() hello: DeviceHello,
  ): Promise<void> {
    if (socket.data.authenticated) {
      // A second hello on a live session is either a bug or an attempt to renegotiate capabilities mid-stream.
      // Neither should widen what the session may do, so it is ignored.
      return;
    }

    const device = await this.deviceSessionService.authenticate(
      String((socket.handshake.auth as Record<string, unknown>)?.deviceToken ?? ''),
    );

    if (!device) {
      socket.emit('session.error', protocolError('device_revoked', 'the device credential is no longer valid'));
      socket.disconnect(true);

      return;
    }

    const result = await this.deviceSessionService.completeHandshake(
      device,
      hello,
      socket.data.challengeNonce,
      socket.data.challengeExpiresAt,
    );

    if (!result.ok) {
      socket.emit('session.error', result.error);
      socket.disconnect(true);

      return;
    }

    socket.data.authenticated = true;
    socket.data.sessionId = result.sessionId;
    socket.data.capabilities = result.capabilities;
    this.registry.register(socket);

    socket.emit(DEVICE_CHANNELS.welcome, result.welcome);
  }

  @SubscribeMessage(DEVICE_CHANNELS.commandAck)
  async handleCommandAck(
    @ConnectedSocket() socket: DeviceSocket,
    @MessageBody() acknowledgement: CommandAcknowledgement,
  ): Promise<void> {
    if (!this.requireAuthenticated(socket)) {
      return;
    }

    await this.ingestService.acknowledgeCommand(socket.data.deviceId, acknowledgement);
  }

  /**
   * Accepts a batch of events and answers with how far the cloud has durably stored them.
   *
   * The reply is the device's signal to prune its outbox, so it is sent only after the ingest transaction has
   * committed. A device that gets no reply resends, which is correct and cheap because the events carry ids the
   * cloud deduplicates on.
   */
  @SubscribeMessage(DEVICE_CHANNELS.events)
  async handleEvents(
    @ConnectedSocket() socket: DeviceSocket,
    @MessageBody() batch: DeviceEventBatch,
  ): Promise<void> {
    if (!this.requireAuthenticated(socket)) {
      return;
    }

    const acknowledgements = await this.ingestService.ingestEvents(
      socket.data.deviceId,
      socket.data.organizationId,
      batch?.events ?? [],
    );

    for (const acknowledgement of acknowledgements) {
      socket.emit(DEVICE_CHANNELS.eventAck, acknowledgement);
    }
  }

  @SubscribeMessage(DEVICE_CHANNELS.heartbeat)
  async handleHeartbeat(@ConnectedSocket() socket: DeviceSocket): Promise<void> {
    if (!this.requireAuthenticated(socket)) {
      return;
    }

    await this.deviceSessionService.heartbeat(socket.data.deviceId, socket.data.sessionId);
  }

  async handleDisconnect(socket: DeviceSocket): Promise<void> {
    if (!socket.data?.deviceId) {
      return;
    }

    this.registry.unregister(socket);

    if (socket.data.authenticated) {
      await this.deviceSessionService.closeSession(
        { id: socket.data.deviceId, organizationId: socket.data.organizationId },
        socket.data.sessionId,
        'socket closed',
      );
    }

    this.logger.log(`device ${socket.data.deviceId} disconnected`);
  }

  private requireAuthenticated(socket: DeviceSocket): boolean {
    if (socket.data?.authenticated) {
      return true;
    }

    socket.emit(
      'session.error',
      protocolError('authentication_required', 'complete the handshake before sending messages'),
    );
    socket.disconnect(true);

    return false;
  }
}
