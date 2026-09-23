import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PROTOCOL_VERSION } from '@vibe-kanban-cloud/contracts';
import { Pool } from 'pg';
import { getAppConfig } from '../../config/utils/config-reader.util';
import { RealtimeRegistryService } from '../../realtime/services/realtime-registry.service';
import type { HealthResponse } from '../types/health-response.type';

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(Pool) private readonly pool: Pool,
    private readonly configService: ConfigService,
    private readonly registry: RealtimeRegistryService,
  ) {}

  /**
   * Reports degraded rather than throwing when the database is unreachable.
   *
   * A health endpoint that fails the same way as the thing it is reporting on tells an operator nothing. This
   * one answers, and says what is wrong.
   */
  async check(): Promise<HealthResponse> {
    let database: 'up' | 'down' = 'up';

    try {
      await this.pool.query('SELECT 1');
    } catch (error) {
      database = 'down';
      this.logger.error(
        'database health check failed',
        error instanceof Error ? error.stack : String(error),
      );
    }

    return {
      status: database === 'up' ? 'ok' : 'degraded',
      version: getAppConfig(this.configService).version,
      protocolVersion: PROTOCOL_VERSION,
      database,
      connectedDevices: this.registry.connectedDeviceIds().length,
      uptimeSeconds: Math.round(process.uptime()),
    };
  }
}
