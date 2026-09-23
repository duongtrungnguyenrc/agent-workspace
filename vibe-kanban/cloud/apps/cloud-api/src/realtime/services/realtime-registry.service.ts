import { Injectable, Logger } from '@nestjs/common';
import type { DeviceSocket } from '../types/device-socket.type';

/**
 * Which devices this replica is holding a socket for.
 *
 * The register is deliberately local. A device is connected to exactly one process, so "can I deliver to this
 * device" is a question only that process can answer — and the outbox dispatcher asks it before claiming work,
 * which is what stops one replica from taking messages it could never deliver.
 */
@Injectable()
export class RealtimeRegistryService {
  private readonly logger = new Logger(RealtimeRegistryService.name);

  private readonly sockets = new Map<string, DeviceSocket>();

  register(socket: DeviceSocket): void {
    const existing = this.sockets.get(socket.data.deviceId);

    if (existing && existing.id !== socket.id) {
      // One device, one connection. A second socket means the first is a leftover from a link that dropped
      // without a close, and keeping both would split its command stream in two.
      this.logger.warn(
        `device ${socket.data.deviceId} reconnected; closing the previous socket`,
      );
      existing.disconnect(true);
    }

    this.sockets.set(socket.data.deviceId, socket);
  }

  unregister(socket: DeviceSocket): void {
    const existing = this.sockets.get(socket.data.deviceId);

    // Only forget the device if this exact socket is the one on record. A late close from a replaced socket
    // must not evict the connection that replaced it.
    if (existing?.id === socket.id) {
      this.sockets.delete(socket.data.deviceId);
    }
  }

  get(deviceId: string): DeviceSocket | undefined {
    return this.sockets.get(deviceId);
  }

  connectedDeviceIds(): string[] {
    return [...this.sockets.keys()];
  }

  isConnected(deviceId: string): boolean {
    return this.sockets.has(deviceId);
  }
}
