export type HealthStatus = 'ok' | 'degraded';

export type HealthResponse = {
  status: HealthStatus;
  version: string;
  protocolVersion: number;
  database: 'up' | 'down';
  connectedDevices: number;
  uptimeSeconds: number;
};
