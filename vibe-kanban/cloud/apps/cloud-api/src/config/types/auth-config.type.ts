export type AuthConfig = {
  jwtSecret: string;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
};
