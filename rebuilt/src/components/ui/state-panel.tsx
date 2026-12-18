import type { CSSProperties, ReactNode } from 'react';
import type { SafeApiError } from '@/lib/api-types';
import { formatUtcClock } from '@/lib/ui/format';

/** A grey placeholder block. No fake numbers while loading. */
export function Skeleton({ width = '100%', height, style }: { width?: number | string; height: number | string; style?: CSSProperties }) {
  return <div className="ui-skeleton" style={{ width, height, ...style }} aria-hidden="true" />;
}

export type StatePanelProps =
  /** Grey blocks roughly the shape of the result; pass children for a custom shape. */
  | { kind: 'loading'; label?: string; children?: ReactNode }
  /** Nothing to show: say why and offer one or two next steps. */
  | { kind: 'empty'; title: string; message: ReactNode; actions?: ReactNode }
  /** Which part failed (title), why and what to do (the error's message and hint), Retry, then the code. */
  | { kind: 'error'; error: SafeApiError; title?: string; onRetry?: () => void; retrying?: boolean }
  /**
   * The data needs an API key the app does not have. `error` is the route's
   * 401: its hint (written on the server) says where the key goes. The client
   * bundle never names the key variable; scripts/app-contract.mjs checks that.
   */
  | { kind: 'needs-key'; error: SafeApiError; title?: string; message?: ReactNode }
  /** One part failed while the rest loaded: a one-line notice in place of that part. */
  | { kind: 'partial'; message: ReactNode; onRetry?: () => void; retrying?: boolean }
  /** Less history than the view covers: draw what exists (children), then explain. */
  | { kind: 'short-history'; title: string; message: ReactNode; children?: ReactNode };

/** The shared recipe for loading, empty, error, missing key, partial and short-history states. */
export function StatePanel(props: StatePanelProps) {
  switch (props.kind) {
    case 'loading':
      return (
        <div className="ui-state" role="status" aria-label={props.label ?? 'Loading'}>
          {props.children ?? (
            <>
              <Skeleton width="28%" height={10} />
              <Skeleton width="58%" height={30} />
              <Skeleton width="36%" height={10} />
              <Skeleton height={130} style={{ marginTop: 10 }} />
            </>
          )}
        </div>
      );
    case 'empty':
      return (
        <div className="ui-state">
          <h3>{props.title}</h3>
          <p>{props.message}</p>
          {props.actions ? <div className="ui-state-actions">{props.actions}</div> : null}
        </div>
      );
    case 'error': {
      const { error } = props;
      const canRetry = Boolean(props.onRetry) && error.retryable;
      return (
        <div className="ui-state" role="alert">
          <h3>{props.title ?? error.title}</h3>
          <p>{error.message}</p>
          <p>{error.hint}</p>
          {canRetry ? (
            <div className="ui-state-actions">
              <button type="button" className="ui-button" data-variant="primary" onClick={props.onRetry} disabled={props.retrying}>
                {props.retrying ? 'Retrying…' : 'Try again'}
              </button>
            </div>
          ) : null}
          <div className="ui-state-code ui-mono">
            {error.code} · {error.status}
          </div>
        </div>
      );
    }
    case 'needs-key':
      return (
        <div className="ui-state">
          <h3>{props.title ?? 'This data needs an API key'}</h3>
          <p>
            {props.message ??
              'Market data works without a key; wallet data does not. Save a key once; the app reads it on the server only.'}
          </p>
          <div className="ui-state-actions">
            <span className="ui-command ui-mono">surf auth --api-key</span>
          </div>
          <div className="ui-state-code">Or: {props.error.hint}</div>
        </div>
      );
    case 'partial':
      return (
        <div className="ui-notice" role="status">
          <i className="ui-dot" data-tone="warn" />
          <span>{props.message}</span>
          <span className="ui-spacer" />
          {props.onRetry ? (
            <button type="button" className="ui-button" onClick={props.onRetry} disabled={props.retrying}>
              {props.retrying ? 'Retrying…' : 'Retry'}
            </button>
          ) : null}
        </div>
      );
    case 'short-history':
      return (
        <div className="ui-state">
          {props.children}
          <h3>{props.title}</h3>
          <p>{props.message}</p>
        </div>
      );
  }
}

export interface StaleBannerProps {
  /** fetchedAt of the data still on screen. */
  shownAt: number;
  /** The refresh that failed. */
  error: SafeApiError;
  onRetry?: () => void;
  retrying?: boolean;
}

/**
 * A refresh failed but older data is still on screen. One line above the
 * panels: what time is shown, why the refresh failed, and Retry (the apps never
 * retry on their own).
 */
export function StaleBanner({ shownAt, error, onRetry, retrying }: StaleBannerProps) {
  return (
    <section className="ui-panel ui-notice" role="status" aria-label="Stale data">
      <i className="ui-dot" data-tone="warn" />
      <b>Stale · showing {formatUtcClock(shownAt)} UTC</b>
      <span>
        Refresh failed: {error.title} ({error.status}). {error.hint}
      </span>
      <span className="ui-spacer" />
      {onRetry && error.retryable ? (
        <button type="button" className="ui-button" onClick={onRetry} disabled={retrying}>
          {retrying ? 'Retrying…' : 'Retry now'}
        </button>
      ) : null}
    </section>
  );
}
