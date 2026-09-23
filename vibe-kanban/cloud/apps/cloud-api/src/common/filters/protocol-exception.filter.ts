import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ProtocolViolation, redact } from '@vibe-kanban-cloud/contracts';
import type { ProtocolErrorCode } from '@vibe-kanban-cloud/contracts';
import type { Response } from 'express';

/**
 * Renders a protocol violation as an HTTP response without inventing a second error vocabulary.
 *
 * The body a browser receives is the same `ProtocolError` shape a device receives over the socket, so one client
 * type can be written against one taxonomy.
 */
const STATUS_BY_CODE: Partial<Record<ProtocolErrorCode, HttpStatus>> = {
  authentication_required: HttpStatus.UNAUTHORIZED,
  permission_denied: HttpStatus.FORBIDDEN,
  tenant_mismatch: HttpStatus.FORBIDDEN,
  approval_required: HttpStatus.FORBIDDEN,
  approval_stale: HttpStatus.CONFLICT,
  command_replayed: HttpStatus.CONFLICT,
  device_unknown: HttpStatus.NOT_FOUND,
  workspace_invalid: HttpStatus.NOT_FOUND,
  device_revoked: HttpStatus.GONE,
  command_expired: HttpStatus.GONE,
  invalid_request: HttpStatus.BAD_REQUEST,
  signature_invalid: HttpStatus.BAD_REQUEST,
  protocol_unsupported: HttpStatus.BAD_REQUEST,
  capability_mismatch: HttpStatus.BAD_REQUEST,
  device_offline: HttpStatus.SERVICE_UNAVAILABLE,
  workspace_unavailable: HttpStatus.SERVICE_UNAVAILABLE,
  concurrency_limited: HttpStatus.TOO_MANY_REQUESTS,
  budget_exceeded: HttpStatus.PAYMENT_REQUIRED,
};

@Catch(ProtocolViolation)
export class ProtocolExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProtocolExceptionFilter.name);

  catch(exception: ProtocolViolation, host: ArgumentsHost): void {
    const status = STATUS_BY_CODE[exception.code] ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const body = redact(exception.toProtocolError());

    this.logger.warn(`${exception.code}: ${exception.message}`);

    host.switchToHttp().getResponse<Response>().status(status).json(body);
  }
}
