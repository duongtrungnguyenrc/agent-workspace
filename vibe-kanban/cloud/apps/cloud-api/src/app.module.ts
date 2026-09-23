import { Logger, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { TransactionalModule } from '@nestplatform/transactional';
import { PgTransactionAdapter } from '@nestplatform/transactional-pg';
import { Pool } from 'pg';
import { AuditModule } from './audit/audit.module';
import { ProtocolExceptionFilter } from './common/filters/protocol-exception.filter';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { validateEnvironment } from './config/utils/environment-validation.util';
import { DatabaseModule } from './database/database.module';
import { DevicesModule } from './devices/devices.module';
import { HealthModule } from './health/health.module';
import { IdentityModule } from './identity/identity.module';
import { OutboxModule } from './outbox/outbox.module';
import { RealtimeModule } from './realtime/realtime.module';
import { RunsModule } from './runs/runs.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import morgan from 'morgan';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      expandVariables: true,
      validate: validateEnvironment,
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    TransactionalModule.registerAsync({
      inject: [Pool],
      useFactory: (pool: Pool) => ({
        adapters: new PgTransactionAdapter(pool),
      }),
    }),
    AuditModule,
    OutboxModule,
    IdentityModule,
    TenancyModule,
    DevicesModule,
    WorkspacesModule,
    RunsModule,
    RealtimeModule,
    HealthModule,
  ],
  providers: [
    // Registered globally so a new controller is protected by default and exposing one takes a visible
    // `@Public()`. The organization guard stays per-controller, because it needs a route that names a tenant.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_FILTER, useClass: ProtocolExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  public constructor(private readonly configService: ConfigService) {}

  public configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(
        morgan(
          this.configService.get('NODE_ENV') === 'production' ? 'combined' : 'dev',
          {
            stream: {
              write: (message: string) => {
                Logger.debug(message.trim());
              },
            },
          },
        ),
      )
      .forRoutes('*');
  }
}
