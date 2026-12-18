import { useEffect } from 'react';

let holders = 0;

/**
 * A window hidden in the tray is unloaded after a minute to free memory. Components hold it loaded
 * while they have something that cannot be recreated: an unsaved edit, a running job, an AI result.
 */
export function useKeepAlive(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    if (++holders === 1) window.chronolens.setKeepAlive(true);
    return () => {
      if (--holders === 0) window.chronolens.setKeepAlive(false);
    };
  }, [active]);
}
