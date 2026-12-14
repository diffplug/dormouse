import { useEffect, useRef, type CSSProperties } from 'react';
import { useWindowShown } from './use-surface-visibility';

export type ShellSpawnNoticeState = {
  id: string;
  text: string;
  nonce: number;
  duration: number;
};

/** A short notice under a pane's header, gone after `duration`. */
export function ShellSpawnNotice({
  notice,
  onExpire,
  paneElements,
  version,
}: {
  notice: ShellSpawnNoticeState | null;
  onExpire: (nonce: number) => void;
  paneElements: Map<string, HTMLElement>;
  version: number;
}) {
  void version;
  // A hidden window holds the notice, its fade and its timer, so it never
  // expires unseen.
  const shown = useWindowShown();
  const left = useRef({ nonce: -1, ms: 0 });
  useEffect(() => {
    if (!notice || !shown) return;
    if (left.current.nonce !== notice.nonce) left.current = { nonce: notice.nonce, ms: notice.duration };
    const start = performance.now();
    const timer = setTimeout(() => onExpire(notice.nonce), left.current.ms);
    return () => {
      clearTimeout(timer);
      left.current.ms -= performance.now() - start;
    };
  }, [notice, shown, onExpire]);
  if (!notice) return null;
  const target = paneElements.get(notice.id);
  if (!target) return null;
  const rect = target.getBoundingClientRect();
  return (
    <div
      key={notice.nonce}
      className="shell-spawn-notice pointer-events-none fixed z-[90] rounded border border-border bg-surface-raised px-2.5 py-1 font-mono text-xs text-foreground shadow-md"
      style={{
        top: rect.top + 38,
        left: rect.left + rect.width / 2,
        transform: 'translateX(-50%)',
        maxWidth: Math.min(420, Math.max(0, rect.width - 16)),
        '--notice-ms': `${notice.duration}ms`,
        animationPlayState: shown ? undefined : 'paused',
      } as CSSProperties}
    >
      {notice.text}
    </div>
  );
}
