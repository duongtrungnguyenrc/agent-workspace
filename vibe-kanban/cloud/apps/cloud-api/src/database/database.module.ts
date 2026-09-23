import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { createPgPool } from './database.provider';
import { DatabaseLifecycleService } from './services/database-lifecycle.service';
import { DatabaseMigrationService } from './services/database-migration.service';

@Global()
@Module({
  providers: [
    {
      provide: Pool,
      inject: [ConfigService],
      useFactory: createPgPool,
    },
    DatabaseLifecycleService,
    DatabaseMigrationService,
  ],
  exports: [Pool, DatabaseMigrationService],
})
export class DatabaseModule {}
