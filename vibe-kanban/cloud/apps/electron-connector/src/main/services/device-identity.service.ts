import { platform } from 'node:os';
import { generateSigningKeyPair, signChallenge } from '@vibe-kanban-cloud/contracts/node';
import type { DevicePlatform } from '@vibe-kanban-cloud/contracts';
import { CONNECTOR_CAPABILITIES } from '../types/connector.type';
import type { DeviceIdentity } from '../types/connector.type';
import type { SecureStoreService } from './secure-store.service';

const currentPlatform = (): DevicePlatform => {
  const value = platform();

  return value === 'darwin' || value === 'win32' ? value : 'linux';
};

/**
 * Enrollment and device identity.
 *
 * The keypair is generated here and the private half never leaves this process: the cloud is told the public
 * key, and everything the device later proves about itself is proved by signing, not by presenting a secret it
 * shares with anyone.
 */
export class DeviceIdentityService {
  private identity: DeviceIdentity | null;

  constructor(
    private readonly store: SecureStoreService,
    private readonly appVersion: string,
  ) {
    this.identity = this.store.read<DeviceIdentity>('identity');
  }

  current(): DeviceIdentity | null {
    return this.identity;
  }

  /**
   * Signs in as the user, enrolls this machine, and keeps only what the device needs afterwards.
   *
   * The password is used once, to obtain an access token, and is never stored. What persists is the device
   * token and the keypair — credentials scoped to this machine, which an administrator can revoke without
   * touching the person's account.
   */
  async enroll(request: {
    cloudUrl: string;
    email: string;
    password: string;
    organizationId: string;
    deviceName: string;
  }): Promise<DeviceIdentity> {
    const baseUrl = request.cloudUrl.replace(/\/+$/, '');
    const session = await this.post<{ accessToken: string }>(`${baseUrl}/auth/login`, {
      email: request.email,
      password: request.password,
    });

    const { publicKey, privateKey } = generateSigningKeyPair();
    const enrollment = await this.post<{
      device: { id: string; organizationId: string };
      deviceToken: string;
      cloudPublicKey: string;
    }>(
      `${baseUrl}/organizations/${request.organizationId}/devices`,
      {
        name: request.deviceName,
        platform: currentPlatform(),
        appVersion: this.appVersion,
        publicKey,
        capabilities: [...CONNECTOR_CAPABILITIES],
      },
      session.accessToken,
    );

    const identity: DeviceIdentity = {
      deviceId: enrollment.device.id,
      organizationId: enrollment.device.organizationId,
      deviceName: request.deviceName,
      cloudUrl: baseUrl,
      platform: currentPlatform(),
      publicKey,
      privateKey,
      deviceToken: enrollment.deviceToken,
      cloudPublicKey: enrollment.cloudPublicKey,
    };

    this.store.write('identity', identity);
    this.identity = identity;

    return identity;
  }

  signOut(): void {
    this.store.clear('identity');
    this.identity = null;
  }

  /** Proves possession of the enrolled private key for one specific session. */
  answerChallenge(nonce: string): string {
    if (!this.identity) {
      throw new Error('the device is not enrolled');
    }

    return signChallenge(nonce, this.identity.privateKey);
  }

  private async post<T>(url: string, body: unknown, accessToken?: string): Promise<T> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as { message?: string } | null;

      throw new Error(detail?.message ?? `the cloud refused the request (${response.status})`);
    }

    return (await response.json()) as T;
  }
}
