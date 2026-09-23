import { ConfigService } from '@nestjs/config';
import { DatabaseConfig } from '../../database/types/database-config.type';
import { AppConfig } from '../types/app-config.type';
import { AuthConfig } from '../types/auth-config.type';
import { DatabaseMigrationConfig } from '../types/database-migration-config.type';
import { NodeEnv } from '../types/node-env.type';
import { ProtocolConfig } from '../types/protocol-config.type';
import { SwaggerConfig } from '../types/swagger-config.type';

const DEFAULT_PORT = 8090;
const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 2_000;
const DEFAULT_ACCESS_TTL_SECONDS = 900;
const DEFAULT_REFRESH_TTL_SECONDS = 2_592_000;
const DEFAULT_COMMAND_TTL_SECONDS = 300;
const DEFAULT_LEASE_TTL_SECONDS = 60;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

const splitList = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

/**
 * PEM keys arrive from `.env` as a single line with escaped newlines, because dotenv has no multi-line form that
 * survives every shell. Restoring them here keeps the escaping an environment detail rather than something every
 * caller of the signing service has to remember.
 */
const readPem = (value: string | undefined): string => (value ?? '').replace(/\\n/g, '\n').trim();

export const getAppConfig = (configService: ConfigService): AppConfig => ({
  name: configService.get<string>('APP_NAME', 'vibe-kanban-cloud-api'),
  nodeEnv: configService.get<NodeEnv>('NODE_ENV', 'development'),
  port: configService.get<number>('PORT', DEFAULT_PORT),
  version: configService.get<string>('APP_VERSION', '0.1.0'),
  corsOrigins: splitList(configService.get<string>('CORS_ORIGINS')),
  validation: {
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  },
});

export const getDatabaseConfig = (configService: ConfigService): DatabaseConfig => {
  const connectionString = configService.get<string>('DATABASE_URL');

  return {
    connectionString,
    host: connectionString ? undefined : configService.get<string>('PGHOST'),
    port: configService.get<number>('PGPORT'),
    database: configService.get<string>('PGDATABASE'),
    user: configService.get<string>('PGUSER'),
    password: configService.get<string>('PGPASSWORD'),
    max: configService.get<number>('PGPOOL_MAX', DEFAULT_POOL_MAX),
    idleTimeoutMillis: configService.get<number>(
      'PGPOOL_IDLE_TIMEOUT_MS',
      DEFAULT_IDLE_TIMEOUT_MS,
    ),
    connectionTimeoutMillis: configService.get<number>(
      'PGPOOL_CONNECTION_TIMEOUT_MS',
      DEFAULT_CONNECTION_TIMEOUT_MS,
    ),
  };
};

export const getDatabaseMigrationConfig = (
  configService: ConfigService,
): DatabaseMigrationConfig => ({
  migrateOnStart: configService.get<boolean>('DATABASE_MIGRATE_ON_START', true),
});

export const getAuthConfig = (configService: ConfigService): AuthConfig => ({
  jwtSecret: configService.get<string>('JWT_SECRET', ''),
  accessTtlSeconds: configService.get<number>(
    'JWT_ACCESS_TTL_SECONDS',
    DEFAULT_ACCESS_TTL_SECONDS,
  ),
  refreshTtlSeconds: configService.get<number>(
    'JWT_REFRESH_TTL_SECONDS',
    DEFAULT_REFRESH_TTL_SECONDS,
  ),
});

export const getProtocolConfig = (configService: ConfigService): ProtocolConfig => ({
  signingPrivateKey: readPem(configService.get<string>('COMMAND_SIGNING_PRIVATE_KEY')),
  signingPublicKey: readPem(configService.get<string>('COMMAND_SIGNING_PUBLIC_KEY')),
  commandTtlSeconds: configService.get<number>('COMMAND_TTL_SECONDS', DEFAULT_COMMAND_TTL_SECONDS),
  leaseTtlSeconds: configService.get<number>('LEASE_TTL_SECONDS', DEFAULT_LEASE_TTL_SECONDS),
  heartbeatIntervalMs: configService.get<number>(
    'DEVICE_HEARTBEAT_INTERVAL_MS',
    DEFAULT_HEARTBEAT_INTERVAL_MS,
  ),
  minimumConnectorVersion: configService.get<string>('MINIMUM_CONNECTOR_VERSION', '0.1.0'),
});

export const getSwaggerConfig = (configService: ConfigService): SwaggerConfig => ({
  title: configService.get<string>('SWAGGER_TITLE', 'Vibe Kanban Cloud API'),
  description: configService.get<string>(
    'SWAGGER_DESCRIPTION',
    'Cloud control plane for Vibe Kanban devices, workspaces, and runs',
  ),
  version: configService.get<string>(
    'SWAGGER_VERSION',
    configService.get<string>('APP_VERSION', '0.1.0'),
  ),
  path: configService.get<string>('SWAGGER_PATH', 'docs'),
});
