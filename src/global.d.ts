import type { ChronoLensApi } from '../electron/preload';

declare global {
  interface Window {
    chronolens: ChronoLensApi;
  }
}

export {};
