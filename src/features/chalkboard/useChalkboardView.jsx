import React from "react";

// Keep one neighbouring strip on either side. Only visible images hold back
// the unread markers, and scrolling back can use the browser's image cache.
export default function useChalkboardView(strips, viewport, onFailure) {
  const [loaded, setLoaded] = React.useState(() => new Set());
  const left = viewport.scrollLeft / viewport.scale;
  const right = left + viewport.width / viewport.scale;
  let pending = false;
  const images = [];
  for (const strip of strips || []) {
    const end = strip.left + strip.width;
    if (end < left - strip.width || strip.left > right + strip.width) continue;
    const visible = end > left && strip.left < right;
    if (visible && !loaded.has(strip.token)) pending = true;
    const x = Math.round(strip.left * viewport.scale);
    images.push(<img key={strip.token} className="chalkboard-strip" alt="" draggable={false}
      style={{ left: x, width: Math.round(end * viewport.scale) - x }}
      src={`/api/chalkboard/view/${strip.token}`} decoding="async"
      onLoad={() => setLoaded(previous => {
        if (previous.has(strip.token)) return previous;
        const next = new Set(previous);
        next.add(strip.token);
        if (next.size > 48) next.delete(next.values().next().value);
        return next;
      })}
      onError={() => onFailure(strip.token)} />);
  }
  return { images, pending };
}
