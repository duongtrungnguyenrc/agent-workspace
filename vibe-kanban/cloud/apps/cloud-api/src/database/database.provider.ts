import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { getDatabaseConfig } from '../config/utils/config-reader.util';

export const createPgPool = (configService: ConfigService): Pool =>
  new Pool(getDatabaseConfig(configService));
