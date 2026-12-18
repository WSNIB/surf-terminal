'use client';

import { useEffect, type ReactNode } from 'react';
import type { AuthBillingHint } from '@/lib/api-types';
import { formatBilling, formatUtcClock, formatUtcDateTime } from '@/lib/ui/format';
import { ThemeToggle } from './theme-toggle';

/** What the top bar says about the data on screen. */
export type Freshness =
  /** Nothing requested yet (the page waits for an address or a search). `label` defaults to "Waiting for input". */
  | { status: 'idle'; label?: string }
  | { status: 'loading' }
  | { status: 'live'; fetchedAt: number; cacheTtlMs?: number }
  /** Showing older data because the last refresh failed. */
  | { status: 'stale'; fetchedAt: number }
  | { status: 'unavailable' };

export interface TopBarProps {
  appName: string;
  /** Short context after the name, e.g. "BTC · 30 days". Hidden on phones. */
  crumb?: ReactNode;
  freshness: Freshness;
  /** Omit to hide the Refresh button. The R key triggers it too. */
  onRefresh?: () => void;
  /** A refresh is running: the button says "Refreshing…" and is disabled. */
  refreshing?: boolean;
  /** Disable Refresh without saying it is refreshing, e.g. during the first load. */
  refreshDisabled?: boolean;
  /** Extra controls placed before the theme switch. */
  actions?: ReactNode;
}

export interface AppShellProps extends TopBarProps {
  children: ReactNode;
}

/** Page frame: top bar, then the panels. Put MetaFooter inside the last Panel. */
export function AppShell({ children, ...topBar }: AppShellProps) {
  return (
    <div className="ui-page">
      <TopBar {...topBar} />
      <main className="ui-main">{children}</main>
    </div>
  );
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function TopBar({ appName, crumb, freshness, onRefresh, refreshing = false, refreshDisabled = false, actions }: TopBarProps) {
  const blocked = refreshing || refreshDisabled;
  useEffect(() => {
    if (!onRefresh) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'r' && event.key !== 'R') return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || isTyping(event.target)) return;
      event.preventDefault();
      if (!blocked) onRefresh();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onRefresh, blocked]);

  return (
    <header className="ui-topbar">
      <svg className="ui-mark" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
        <rect x="1" y="1" width="7" height="7" rx="1.5" />
        <rect x="10" y="1" width="7" height="7" rx="1.5" opacity=".45" />
        <rect x="1" y="10" width="7" height="7" rx="1.5" opacity=".45" />
        <rect x="10" y="10" width="7" height="7" rx="1.5" opacity=".2" />
      </svg>
      <h1 className="ui-app-name">{appName}</h1>
      {crumb ? <span className="ui-crumb">/ {crumb}</span> : null}
      <span className="ui-spacer" />
      <FreshnessLabel freshness={freshness} />
      {actions}
      <ThemeToggle />
      {onRefresh ? (
        <button type="button" className="ui-button" onClick={onRefresh} disabled={blocked} aria-keyshortcuts="R">
          {refreshing ? 'Refreshing…' : 'Refresh'}
          <kbd className="ui-kbd" aria-hidden="true">
            R
          </kbd>
        </button>
      ) : null}
    </header>
  );
}

function FreshnessLabel({ freshness }: { freshness: Freshness }) {
  switch (freshness.status) {
    case 'idle':
      return (
        <span className="ui-freshness" role="status">
          <i className="ui-dot" data-tone="idle" />
          {freshness.label ?? 'Waiting for input'}
        </span>
      );
    case 'loading':
      return (
        <span className="ui-freshness" role="status">
          <i className="ui-dot" />
          Loading…
        </span>
      );
    case 'live':
      return (
        <span className="ui-freshness" role="status" title={formatUtcDateTime(freshness.fetchedAt)}>
          <i className="ui-dot" data-tone="live" />
          {formatUtcClock(freshness.fetchedAt)} UTC
          {freshness.cacheTtlMs ? (
            <span className="ui-long">· {Math.round(freshness.cacheTtlMs / 1000)} s cache</span>
          ) : null}
        </span>
      );
    case 'stale':
      return (
        <span className="ui-freshness" role="status" title={formatUtcDateTime(freshness.fetchedAt)}>
          <i className="ui-dot" data-tone="warn" />
          Stale · {formatUtcClock(freshness.fetchedAt)} UTC
        </span>
      );
    case 'unavailable':
      return (
        <span className="ui-freshness" role="status">
          <i className="ui-dot" data-tone="error" />
          No data
        </span>
      );
  }
}

export interface MetaFooterProps {
  /** The route's `source` label, e.g. "Surf market price API". */
  source?: string | null;
  authModeHint?: AuthBillingHint | null;
  fetchedAt?: number | null;
  /** True when the route answered from its in-memory cache. */
  cached?: boolean;
  /**
   * Replaces the who-pays line worked out from `authModeHint`, e.g.
   * "Billed to your API key · no free quota" for data that has no anonymous quota.
   */
  billing?: ReactNode;
  /** Extra facts shown first, e.g. "720 samples · hourly". */
  children?: ReactNode;
}

/** Data source · who pays · when it was fetched (UTC). Last child of the last Panel. */
export function MetaFooter({ source, authModeHint, fetchedAt, cached, billing, children }: MetaFooterProps) {
  return (
    <footer className="ui-footer">
      {children}
      {source ? <span>Source: {source}</span> : null}
      <span>{billing ?? formatBilling(authModeHint)}</span>
      {fetchedAt ? (
        <span>
          {cached ? 'Cached' : 'Fetched'} {formatUtcDateTime(fetchedAt)}
        </span>
      ) : null}
      <span>All times UTC</span>
    </footer>
  );
}
