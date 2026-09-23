import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server } from 'socket.io';
import {
  protocolError,
  roomForOrganization,
  roomForProject,
  roomForRun,
} from '@vibe-kanban-cloud/contracts';
import { MembershipRepository } from '../../tenancy/repositories/membership.repository';
import { RunRepository } from '../../runs/repositories/run.repository';
import type { AccessTokenClaims } from '../../common/types/access-token-claims.type';
import type { ConsoleSocket } from '../types/device-socket.type';

type SubscribeRequest = {
  organizationId?: string;
  projectId?: string;
  runId?: string;
};

/**
 * The browser plane.
 *
 * Subscription is the authorization boundary here, not connection: holding a valid token gets a socket, and
 * nothing else. Each room join is checked against membership at the moment it is asked for, so a token issued
 * before someone left an organization cannot be used to keep watching it.
 */
@WebSocketGateway({ namespace: '/console' })
export class ConsoleGateway implements OnGatewayConnection {
  private readonly logger = new Logger(ConsoleGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly membershipRepository: MembershipRepository,
    private readonly runRepository: RunRepository,
  ) {}

  async handleConnection(socket: ConsoleSocket): Promise<void> {
    const token = String(
      (socket.handshake.auth as Record<string, unknown>)?.accessToken ?? '',
    );

    try {
      const claims = await this.jwtService.verifyAsync<AccessTokenClaims>(token);
      socket.data = {
        userId: claims.sub,
        email: claims.email,
        organizationIds: new Set<string>(),
      };
    } catch {
      socket.emit('session.error', protocolError('authentication_required', 'a valid access token is required'));
      socket.disconnect(true);
    }
  }

  @SubscribeMessage('subscribe')
  async handleSubscribe(
    @ConnectedSocket() socket: ConsoleSocket,
    @MessageBody() request: SubscribeRequest,
  ): Promise<void> {
    const organizationId = request?.organizationId;

    if (!organizationId) {
      socket.emit('session.error', protocolError('invalid_request', 'a subscription must name an organization'));

      return;
    }

    const membership = await this.membershipRepository.findMembership(
      organizationId,
      socket.data.userId,
    );

    if (!membership) {
      socket.emit('session.error', protocolError('permission_denied', 'you are not a member of that organization'));

      return;
    }

    socket.data.organizationIds.add(organizationId);
    await socket.join(roomForOrganization(organizationId));

    if (request.projectId) {
      await socket.join(roomForProject(request.projectId));
    }

    // A run room is joined only after confirming the run is inside an organization this caller belongs to.
    // Without that check, a known run identifier would be enough to watch someone else's transcript.
    if (request.runId) {
      const run = await this.runRepository.findById(organizationId, request.runId);

      if (!run) {
        socket.emit('session.error', protocolError('permission_denied', 'run not found'));

        return;
      }

      await socket.join(roomForRun(run.id));
    }

    socket.emit('subscribed', {
      organizationId,
      projectId: request.projectId ?? null,
      runId: request.runId ?? null,
    });
  }

  @SubscribeMessage('unsubscribe')
  async handleUnsubscribe(
    @ConnectedSocket() socket: ConsoleSocket,
    @MessageBody() request: SubscribeRequest,
  ): Promise<void> {
    for (const room of [
      request?.runId ? roomForRun(request.runId) : null,
      request?.projectId ? roomForProject(request.projectId) : null,
    ]) {
      if (room) {
        await socket.leave(room);
      }
    }
  }
}
