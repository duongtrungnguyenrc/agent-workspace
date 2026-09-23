import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import { NODE_ENVS } from '../types/node-env.type';
import type { NodeEnv } from '../types/node-env.type';

const toBoolean = ({ value }: { value: unknown }): boolean | undefined => {
  if (value === undefined || value === '') {
    return undefined;
  }

  return value === true || value === 'true';
};

export class EnvironmentVariablesDto {
  @IsOptional()
  @IsString()
  APP_NAME?: string;

  @IsOptional()
  @IsString()
  APP_VERSION?: string;

  @IsOptional()
  @IsIn(NODE_ENVS)
  NODE_ENV?: NodeEnv;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65_535)
  PORT?: number;

  @IsOptional()
  @IsString()
  CORS_ORIGINS?: string;

  @IsOptional()
  @IsString()
  DATABASE_URL?: string;

  @IsOptional()
  @IsString()
  PGHOST?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65_535)
  PGPORT?: number;

  @IsOptional()
  @IsString()
  PGDATABASE?: string;

  @IsOptional()
  @IsString()
  PGUSER?: string;

  @IsOptional()
  @IsString()
  PGPASSWORD?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  PGPOOL_MAX?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  PGPOOL_IDLE_TIMEOUT_MS?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  PGPOOL_CONNECTION_TIMEOUT_MS?: number;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  PGSSL?: boolean;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  DATABASE_MIGRATE_ON_START?: boolean;

  /**
   * Required rather than optional: a control plane that signs browser sessions with a default secret is a control
   * plane anyone can impersonate, and a startup failure is a far cheaper way to learn that than an incident.
   */
  @IsString()
  @MinLength(32)
  JWT_SECRET: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(60)
  JWT_ACCESS_TTL_SECONDS?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(300)
  JWT_REFRESH_TTL_SECONDS?: number;

  @IsOptional()
  @IsString()
  COMMAND_SIGNING_PRIVATE_KEY?: string;

  @IsOptional()
  @IsString()
  COMMAND_SIGNING_PUBLIC_KEY?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(30)
  COMMAND_TTL_SECONDS?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  LEASE_TTL_SECONDS?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1_000)
  DEVICE_HEARTBEAT_INTERVAL_MS?: number;

  @IsOptional()
  @IsString()
  MINIMUM_CONNECTOR_VERSION?: string;

  @IsOptional()
  @IsString()
  SWAGGER_TITLE?: string;

  @IsOptional()
  @IsString()
  SWAGGER_DESCRIPTION?: string;

  @IsOptional()
  @IsString()
  SWAGGER_VERSION?: string;

  @IsOptional()
  @IsString()
  SWAGGER_PATH?: string;
}
