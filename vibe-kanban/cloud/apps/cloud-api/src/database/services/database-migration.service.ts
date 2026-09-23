import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { getDatabaseMigrationConfig } from '../../config/utils/config-reader.util';
import type { AppliedMigration, Migration } from '../types/migration.type';

/**
 * Applies the SQL files in `migrations/` in filename order, once each.
 *
 * Two properties matter more than the mechanism. Each file runs inside its own transaction, so a migration that
 * fails leaves the schema exactly as it was. And the whole run holds a Postgres advisory lock, so several API
 * replicas starting at the same moment do not race each other through the same file.
 */
@Injectable()
export class DatabaseMigrationService implements OnModuleInit {
  private static readonly ADVISORY_LOCK_KEY = 8_273_461_209;

  private readonly logger = new Logger(DatabaseMigrationService.name);

  constructor(
    @Inject(Pool) private readonly pool: Pool,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!getDatabaseMigrationConfig(this.configService).migrateOnStart) {
      this.logger.log('migrations are disabled by configuration');

      return;
    }

    await this.migrate();
  }

  async migrate(): Promise<string[]> {
    const client = await this.pool.connect();

    try {
      await client.query('SELECT pg_advisory_lock($1)', [
        DatabaseMigrationService.ADVISORY_LOCK_KEY,
      ]);
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          name text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      const applied = await client.query<{ name: string }>(
        'SELECT name FROM schema_migrations',
      );
      const appliedNames = new Set(applied.rows.map((row) => row.name));
      const pending = this.readMigrations().filter(
        (migration) => !appliedNames.has(migration.name),
      );

      for (const migration of pending) {
        this.logger.log(`applying migration ${migration.name}`);

        try {
          await client.query('BEGIN');
          await client.query(migration.sql);
          await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
            migration.name,
          ]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }

      if (pending.length === 0) {
        this.logger.log('schema is up to date');
      }

      return pending.map((migration) => migration.name);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [
        DatabaseMigrationService.ADVISORY_LOCK_KEY,
      ]);
      client.release();
    }
  }

  async listApplied(): Promise<AppliedMigration[]> {
    const result = await this.pool.query<{ name: string; applied_at: Date }>(
      'SELECT name, applied_at FROM schema_migrations ORDER BY name',
    );

    return result.rows.map((row) => ({
      name: row.name,
      appliedAt: row.applied_at.toISOString(),
    }));
  }

  private readMigrations(): Migration[] {
    const directory = join(__dirname, '..', 'migrations');

    return readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((name) => ({
        name,
        sql: readFileSync(join(directory, name), 'utf8'),
      }));
  }
}
