import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/require-role.decorator';
import { OrganizationAccessGuard } from '../../common/guards/organization-access.guard';
import { AnswerQuestionDto } from '../dto/answer-question.dto';
import { CancelRunDto } from '../dto/cancel-run.dto';
import { CreateRunDto } from '../dto/create-run.dto';
import { RunIngestService } from '../services/run-ingest.service';
import { RunOrchestrationService } from '../services/run-orchestration.service';
import type { AuthenticatedUser } from '../../common/types/authenticated-request.type';
import type { Run, RunQuestion, StoredRunEvent } from '../types/run.type';

const MAX_EVENT_PAGE = 500;

@ApiTags('runs')
@ApiBearerAuth()
@UseGuards(OrganizationAccessGuard)
@Controller('organizations/:organizationId')
export class RunsController {
  constructor(
    private readonly orchestrationService: RunOrchestrationService,
    private readonly ingestService: RunIngestService,
  ) {}

  @Get('projects/:projectId/runs')
  @ApiOkResponse({ description: 'Recent runs in the project' })
  list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ): Promise<Run[]> {
    return this.orchestrationService.list(organizationId, projectId, Math.min(limit, 200));
  }

  @Post('projects/:projectId/runs')
  @RequireRole('developer')
  @ApiCreatedResponse({ description: 'The created run, dispatched when a device is available' })
  create(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() createRunDto: CreateRunDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Run> {
    return this.orchestrationService.createRun({
      organizationId,
      projectId,
      workspaceId: createRunDto.workspaceId,
      requestedBy: user.userId,
      runtime: createRunDto.runtime,
      prompt: createRunDto.prompt,
      permission: createRunDto.permission,
      approvalId: createRunDto.approvalId ?? null,
      // A caller that supplies no key still gets idempotent behaviour for its own retries of this request;
      // it just cannot deduplicate across two separate requests, which is the caller's choice to make.
      idempotencyKey: createRunDto.idempotencyKey ?? randomUUID(),
      instructionFiles: createRunDto.instructionFiles ?? [],
      skills: createRunDto.skills ?? [],
    });
  }

  @Get('runs/:runId')
  @ApiOkResponse({ description: 'One run' })
  get(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ): Promise<Run> {
    return this.orchestrationService.get(organizationId, runId);
  }

  /**
   * The ordered transcript, from a sequence the caller already has.
   *
   * A browser reconnecting to a live run reads from here up to its last known sequence before it trusts the
   * socket, which is what stops a refresh from losing the middle of a transcript.
   */
  @Get('runs/:runId/events')
  @ApiOkResponse({ description: 'Run events after the given sequence, in order' })
  async listEvents(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Query('after', new DefaultValuePipe(0), ParseIntPipe) after: number,
    @Query('limit', new DefaultValuePipe(200), ParseIntPipe) limit: number,
  ): Promise<StoredRunEvent[]> {
    await this.orchestrationService.get(organizationId, runId);

    return this.ingestService.listEvents(runId, after, Math.min(limit, MAX_EVENT_PAGE));
  }

  @Get('runs/:runId/questions')
  @ApiOkResponse({ description: 'Questions this run is still waiting on' })
  async listQuestions(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ): Promise<RunQuestion[]> {
    await this.orchestrationService.get(organizationId, runId);

    return this.ingestService.listOpenQuestions(runId);
  }

  @Post('runs/:runId/answer')
  @RequireRole('developer')
  @ApiOkResponse({ description: 'The run after the answer was dispatched' })
  answer(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() answerQuestionDto: AnswerQuestionDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Run> {
    return this.orchestrationService.answer(
      organizationId,
      runId,
      answerQuestionDto.requestId,
      answerQuestionDto.text,
      user.userId,
    );
  }

  @Post('runs/:runId/cancel')
  @RequireRole('developer')
  @ApiOkResponse({ description: 'The run after cancellation was requested' })
  cancel(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() cancelRunDto: CancelRunDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Run> {
    return this.orchestrationService.cancel(
      organizationId,
      runId,
      cancelRunDto.reason ?? 'cancelled from the console',
      cancelRunDto.force ?? false,
      user.userId,
    );
  }
}
