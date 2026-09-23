import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { LoginDto } from '../dto/login.dto';
import { RefreshDto } from '../dto/refresh.dto';
import { RegisterDto } from '../dto/register.dto';
import { IdentityAuthService } from '../services/identity-auth.service';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../common/types/authenticated-request.type';
import type { AuthSession } from '../types/auth-response.type';

const contextFrom = (request: Request) => ({
  userAgent: String(request.headers['user-agent'] ?? ''),
  remoteAddress: request.ip ?? request.socket.remoteAddress ?? '',
});

@ApiTags('identity')
@Controller('auth')
export class IdentityAuthController {
  constructor(private readonly identityAuthService: IdentityAuthService) {}

  @Public()
  @Post('register')
  @ApiCreatedResponse({ description: 'Registered account and its first session' })
  register(@Body() registerDto: RegisterDto, @Req() request: Request): Promise<AuthSession> {
    return this.identityAuthService.register(
      registerDto.email,
      registerDto.displayName,
      registerDto.password,
      contextFrom(request),
    );
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ description: 'A new session' })
  login(@Body() loginDto: LoginDto, @Req() request: Request): Promise<AuthSession> {
    return this.identityAuthService.login(
      loginDto.email,
      loginDto.password,
      contextFrom(request),
    );
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ description: 'A rotated session' })
  refresh(@Body() refreshDto: RefreshDto): Promise<AuthSession> {
    return this.identityAuthService.refresh(refreshDto.refreshToken);
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOkResponse({ description: 'Session revoked' })
  logout(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    return this.identityAuthService.logout(user.sessionId);
  }
}
