'use client';

import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { resolveActiveTab, tabKeyTarget } from '@/lib/ui/tabs';
import { useMediaQuery } from './use-media-query';

/** Same breakpoint as the phone layout in ui.css. */
const NARROW = '(max-width: 640px)';

export interface SplitTabsPane<T extends string> {
  id: T;
  /** Tab text on phones; the pane's accessible name on wider screens. */
  title: string;
  content: ReactNode;
  className?: string;
}

export interface SplitTabsProps<T extends string> {
  /** Accessible name of the tab list, e.g. "Board". */
  label: string;
  panes: ReadonlyArray<SplitTabsPane<T>>;
  /** Pane shown on phones (controlled); omit to let SplitTabs keep it. */
  value?: T;
  onChange?: (id: T) => void;
  /** Desktop columns; default equal widths. */
  columns?: string;
}

/**
 * Panes side by side on wide screens; on phones (≤ 640 px) one pane at a time
 * behind tabs (role tablist / tab / tabpanel, ←/→/Home/End).
 */
export function SplitTabs<T extends string>({ label, panes, value, onChange, columns }: SplitTabsProps<T>) {
  const uid = useId();
  const narrow = useMediaQuery(NARROW);
  const [own, setOwn] = useState<T | undefined>(panes[0]?.id);
  const active = resolveActiveTab(
    panes.map((pane) => pane.id),
    value ?? own,
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (id: T) => {
    if (value === undefined) setOwn(id);
    if (id !== active) onChange?.(id);
  };
  const tabId = (id: T) => `${uid}-tab-${id}`;
  const paneId = (id: T) => `${uid}-pane-${id}`;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const target = tabKeyTarget(index, event.key, panes.length);
    const pane = target === undefined ? undefined : panes[target];
    if (target === undefined || !pane) return;
    event.preventDefault();
    select(pane.id);
    tabRefs.current[target]?.focus();
  };

  return (
    <div className="ui-split">
      <div className="ui-split-tabs">
        <div className="ui-segmented" role="tablist" aria-label={label}>
          {panes.map((pane, index) => (
            <button
              key={pane.id}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={tabId(pane.id)}
              aria-selected={pane.id === active}
              aria-controls={paneId(pane.id)}
              tabIndex={pane.id === active ? 0 : -1}
              onClick={() => select(pane.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              {pane.title}
            </button>
          ))}
        </div>
      </div>
      <div className="ui-split-panes" style={{ '--split-columns': columns ?? `repeat(${panes.length}, minmax(0, 1fr))` } as CSSProperties}>
        {panes.map((pane) => (
          <section
            key={pane.id}
            id={paneId(pane.id)}
            className={pane.className ? `ui-split-pane ${pane.className}` : 'ui-split-pane'}
            data-active={pane.id === active}
            {...(narrow
              ? { role: 'tabpanel', 'aria-labelledby': tabId(pane.id), hidden: pane.id !== active }
              : { 'aria-label': pane.title })}
          >
            {pane.content}
          </section>
        ))}
      </div>
    </div>
  );
}
