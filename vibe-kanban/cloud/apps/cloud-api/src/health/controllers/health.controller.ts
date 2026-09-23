import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { HealthService } from '../services/health.service';
import type { HealthResponse } from '../types/health-response.type';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Public()
  @Get()
  @ApiOkResponse({ description: 'Liveness and dependency status' })
  check(): Promise<HealthResponse> {
    return this.healthService.check();
  }
}
