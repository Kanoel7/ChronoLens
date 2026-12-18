import type { ChronoLensApi } from '../electron/preload';

declare global {
  /** Injected by Vite from package.json. */
  const __APP_VERSION__: string;
  interface Window {
    chronolens: ChronoLensApi;
  }
}

export {};
