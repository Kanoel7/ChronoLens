import React, { useMemo } from 'react';
import type { ActivityInterval } from '../../shared/types';

interface IntervalTrackProps {
  items: ActivityInterval[];
  dayStartTs: number;
  dayMs: number;
}

/**
 * Read-only timeline track. A busy day has thousands of intervals: they are drawn as one SVG path
 * per color instead of one DOM element each, and stretched by the container when zooming.
 */
export const IntervalTrack = React.memo<IntervalTrackProps>(({ items, dayStartTs, dayMs }) => {
  const paths = useMemo(() => {
    const byColor = new Map<string, string[]>();
    for (const it of items) {
      const color = it.color || '#818cf8';
      const x = ((it.startTs - dayStartTs) / 1000).toFixed(1);
      const w = ((it.endTs - it.startTs) / 1000).toFixed(1);
      let parts = byColor.get(color);
      if (!parts) byColor.set(color, (parts = []));
      parts.push(`M${x} 0h${w}v1h-${w}z`);
    }
    return Array.from(byColor, ([color, parts]) => ({ color, d: parts.join('') }));
  }, [items, dayStartTs]);

  return (
    <svg
      viewBox={`0 0 ${dayMs / 1000} 1`}
      preserveAspectRatio="none"
      className="absolute left-0 top-1 w-full h-[calc(100%-8px)] pointer-events-none"
    >
      {paths.map((p) => (
        <path key={p.color} d={p.d} fill={p.color} fillOpacity={0.65} />
      ))}
    </svg>
  );
});
IntervalTrack.displayName = 'IntervalTrack';
