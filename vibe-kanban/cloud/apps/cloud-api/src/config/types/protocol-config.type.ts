/**
 * The settings that decide what the cloud will sign, how long it stays valid, and which connector builds are
 * still trusted. They sit in configuration rather than in code because an operator has to be able to raise the
 * minimum connector version, or shorten a command's life, without a release.
 */
export type ProtocolConfig = {
  /** PEM ed25519 private key. Signs every command; never leaves the process. */
  signingPrivateKey: string;
  /** PEM ed25519 public key. Handed to devices at enrollment so they can verify what they receive. */
  signingPublicKey: string;
  commandTtlSeconds: number;
  leaseTtlSeconds: number;
  heartbeatIntervalMs: number;
  minimumConnectorVersion: string;
};
