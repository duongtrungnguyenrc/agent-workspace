/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the cloud API lives. Set at build time so one bundle is not pinned to one deployment. */
  readonly VITE_CLOUD_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
