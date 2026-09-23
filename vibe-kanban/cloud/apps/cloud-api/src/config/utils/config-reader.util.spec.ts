import { ConfigService } from '@nestjs/config';
import { getAppConfig, getProtocolConfig } from './config-reader.util';

const configServiceFrom = (values: Record<string, unknown>): ConfigService =>
  ({
    get: <T>(key: string, fallback?: T): T =>
      (values[key] as T) ?? (fallback as T),
  }) as unknown as ConfigService;

describe('config reader', () => {
  it('splits and trims the CORS origin list', () => {
    const config = getAppConfig(
      configServiceFrom({ CORS_ORIGINS: 'http://a.test, http://b.test ,' }),
    );

    expect(config.corsOrigins).toEqual(['http://a.test', 'http://b.test']);
  });

  it('reads an empty CORS list as no configured origin', () => {
    expect(getAppConfig(configServiceFrom({})).corsOrigins).toEqual([]);
  });

  it('restores escaped newlines in a PEM signing key', () => {
    const config = getProtocolConfig(
      configServiceFrom({
        COMMAND_SIGNING_PRIVATE_KEY:
          '-----BEGIN PRIVATE KEY-----\\nMC4CAQ==\\n-----END PRIVATE KEY-----',
      }),
    );

    expect(config.signingPrivateKey).toBe(
      '-----BEGIN PRIVATE KEY-----\nMC4CAQ==\n-----END PRIVATE KEY-----',
    );
  });

  it('falls back to a usable command lifetime when none is configured', () => {
    expect(getProtocolConfig(configServiceFrom({})).commandTtlSeconds).toBe(300);
  });
});
