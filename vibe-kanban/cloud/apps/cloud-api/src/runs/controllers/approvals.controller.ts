import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/require-role.decorator';
import { OrganizationAccessGuard } from '../../common/guards/organization-access.guard';
import { CreateApprovalDto } from '../dto/create-approval.dto';
import { DecideApprovalDto } from '../dto/decide-approval.dto';
import { ApprovalService } from '../services/approval.service';
import type { AuthenticatedUser } from '../../common/types/authenticated-request.type';
import type { Approval } from '../types/approval.type';

@ApiTags('approvals')
@ApiBearerAuth()
@UseGuards(OrganizationAccessGuard)
@Controller('organizations/:organizationId')
export class ApprovalsController {
  constructor(private readonly approvalService: ApprovalService) {}

  @Get('projects/:projectId/approvals')
  @ApiOkResponse({ description: 'Approvals raised in the project' })
  list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<Approval[]> {
    return this.approvalService.list(organizationId, projectId);
  }

  @Post('projects/:projectId/approvals')
  @RequireRole('developer')
  @ApiCreatedResponse({ description: 'A plan awaiting a decision' })
  request(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() createApprovalDto: CreateApprovalDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Approval> {
    return this.approvalService.request({
      organizationId,
      projectId,
      planText: createApprovalDto.planText,
      requestedPermission: createApprovalDto.requestedPermission,
      requestedBy: user.userId,
    });
  }

  @Get('approvals/:approvalId')
  @ApiOkResponse({ description: 'One approval' })
  get(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
  ): Promise<Approval> {
    return this.approvalService.get(organizationId, approvalId);
  }

  /** Deciding is the reviewer's job, which is exactly what the reviewer role exists to name. */
  @Post('approvals/:approvalId/decision')
  @RequireRole('reviewer')
  @ApiOkResponse({ description: 'The approval after the decision' })
  decide(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
    @Body() decideApprovalDto: DecideApprovalDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Approval> {
    return this.approvalService.decide(
      organizationId,
      approvalId,
      decideApprovalDto.decision,
      user.userId,
      decideApprovalDto.note ?? null,
    );
  }
}
