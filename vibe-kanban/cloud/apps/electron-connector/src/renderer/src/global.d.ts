import type { ConnectorApi } from '../../preload/index';

declare global {
  interface Window {
    /** Injected by the preload bridge. The renderer has no other way to reach the main process. */
    connector: ConnectorApi;
  }
}

export {};
