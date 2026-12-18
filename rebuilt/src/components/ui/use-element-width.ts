'use client';

import { useEffect, useState } from 'react';
import { isCompactWidth } from '@/lib/ui/chart-scale';

/**
 * Width of an element in CSS pixels, kept up to date on resize; null until it
 * has been measured. Pass the returned callback as the element's `ref`: it
 * also works when the element mounts after the first render.
 */
export function useElementWidth<T extends HTMLElement = HTMLElement>(): [ref: (node: T | null) => void, width: number | null] {
  const [node, setNode] = useState<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    if (!node) return;
    const measure = () => setWidth(Math.floor(node.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, width];
}

/**
 * Whether a chart in this element uses ChartFrame's compact (phone) layout.
 * Use it to size the data before rendering, e.g. fewer candles on a phone.
 * False until measured, like ChartFrame's first render.
 */
export function useCompactChart<T extends HTMLElement = HTMLElement>(): [ref: (node: T | null) => void, compact: boolean] {
  const [ref, width] = useElementWidth<T>();
  return [ref, width !== null && isCompactWidth(width)];
}
