/**
 * The contract both planes compile against.
 *
 * Everything exported here is pure: no Node built-ins, no framework, no I/O. That is deliberate — the browser
 * console imports the same run states and event kinds the cloud enforces and the connector obeys, so the three
 * cannot drift. Signing needs `node:crypto` and therefore lives behind the `./node` entry point instead.
 */
export * from './identifiers';
export * from './errors';
export * from './runtime/permissions';
export * from './runtime/state-machines';
export * from './protocol/version';
export * from './protocol/command';
export * from './protocol/event';
export * from './protocol/session';
export * from './protocol/validation';
export * from './security/canonical';
export * from './security/redaction';
