import { NodeEnv } from './node-env.type';

export type AppConfig = {
  name: string;
  nodeEnv: NodeEnv;
  port: number;
  version: string;
  corsOrigins: string[];
  validation: {
    transform: boolean;
    whitelist: boolean;
    forbidNonWhitelisted: boolean;
  };
};
