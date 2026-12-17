import { useWorkspaceAlertPolicy } from './wall/use-workspace-alert-policy';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MOTION_MS, POPUP_SURFACE_CLASS } from './design';
import { AlarmSettingsSection } from './SettingsDialog';
import { AlarmUpsellLine, type UpsellTopic } from './AlarmUpsellLine';
import type { AlertSink } from '../lib/alert-delivery-model';
import type { AlarmUpsell } from '../lib/alarm-upsell';
import { useAnchoredMenu, useCloseOnOutsideAndEscape } from './use-anchored-menu';
import { motionIsInstant, OVERLAY_VIEWPORT_MARGIN_PX } from '../lib/ui-geometry';
import { useWindowShown } from './wall/use-surface-visibility';
import { useOccludePaneWebviews } from '../lib/pane-webview-occlusion';

/** How long the preview shows before it fades; also the grace once the line is let go. */
const SHOW_MS = 2000;
/** Long enough to read the live line and reach it. */
const SHOW_WITH_UPSELL_MS = 6000;
const FADE_MS = MOTION_MS.fast;
/** How long the switch shows its old position before it flips, so the change is seen. */
export const FLIP_AFTER_MS = 300;

/** One mount per setting while it shows: a later toggle of the same setting,
 * from its button or the preview's own switch, flips it at once and restarts
 * the countdown, so an earlier confirmation's fade cannot retire the newest. */
export function SettingsPreview({
  sink,
  anchor,
  sequence,
  upsell,
  onToggle,
  onShowSettings,
  onClose,
}: {
  sink: AlertSink;
  anchor: HTMLElement;
  /** Bumped by every toggle. */
  sequence: number;
  onToggle: () => void;
  /** The one live line under the inert section, once earned (`takeAlarmUpsell`). */
  upsell: AlarmUpsell | null;
  onShowSettings: (topic: UpsellTopic) => void;
  onClose: () => void;
}) {
  const { policy: settings } = useWorkspaceAlertPolicy();
  const [fading, setFading] = useState(false);
  // The setting has already changed; the preview opens on its old position,
  // `!enabled`, and flips in view. A toggle while it shows flips at once.
  const [opening] = useState(sequence);
  const [flipped, setFlipped] = useState(motionIsInstant);
  useEffect(() => {
    if (flipped) return;
    const flip = window.setTimeout(() => setFlipped(true), FLIP_AFTER_MS);
    return () => window.clearTimeout(flip);
  }, [flipped]);
  // The pointer over the preview or its button, or focus on the line, holds the preview up.
  const [hovered, setHovered] = useState(false);
  const [anchorHovered, setAnchorHovered] = useState(() => anchor.matches(':hover'));
  const [focused, setFocused] = useState(false);
  const held = hovered || anchorHovered || focused;
  useEffect(() => {
    const enter = () => setAnchorHovered(true);
    const leave = () => setAnchorHovered(false);
    anchor.addEventListener('pointerenter', enter);
    anchor.addEventListener('pointerleave', leave);
    return () => {
      anchor.removeEventListener('pointerenter', enter);
      anchor.removeEventListener('pointerleave', leave);
    };
  }, [anchor]);
  const wasHeld = useRef(false);
  // A hidden window holds it too, for the full time once shown again.
  const shown = useWindowShown();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // Its switch is a choice that draws over the Wall, so pane webviews hide while it shows.
  useOccludePaneWebviews(true);
  const { setTriggerEl, setMenuEl, menuStyle } = useAnchoredMenu(true, 416, {
    side: 'above',
    align: 'end',
  });
  const setSurface = useCallback((element: HTMLDivElement | null) => {
    surfaceRef.current = element;
    setMenuEl(element);
  }, [setMenuEl]);
  useLayoutEffect(() => setTriggerEl(anchor), [anchor, setTriggerEl]);

  useEffect(() => {
    // A line that arrives as the preview fades brings it back.
    setFading(false);
    if (held) wasHeld.current = true;
    if (held || !shown) return;
    const show = upsell && !wasHeld.current ? SHOW_WITH_UPSELL_MS : SHOW_MS;
    const fade = window.setTimeout(() => setFading(true), show);
    const close = window.setTimeout(onClose, show + FADE_MS);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(close);
    };
  }, [held, shown, upsell, onClose, sequence]);

  // A live line can be dismissed; the Escape or a press off the preview still reaches the terminal.
  useCloseOnOutsideAndEscape(upsell !== null, surfaceRef, onClose, { captureKeys: true });

  const label = sink === 'speech' ? 'Spoken alarms' : 'Push notifications';
  const enabled = sink === 'speech' ? settings.speakEnabled : settings.pushEnabled;
  return createPortal(
    <div
      ref={setSurface}
      role="status"
      className={`${POPUP_SURFACE_CLASS} overflow-hidden p-4 transition-opacity ${fading ? 'opacity-0' : 'opacity-100'}`}
      style={{ ...menuStyle, maxWidth: `calc(100% - ${OVERLAY_VIEWPORT_MARGIN_PX * 2}px)` }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      // A press never takes the keyboard from the terminal.
      onMouseDown={(event) => event.preventDefault()}
    >
      <span className="sr-only">{label} {enabled ? 'enabled' : 'disabled'}</span>
      {/* Same section and stored values as Settings. Only its switch is live,
          to the pointer alone: the status line above speaks for it, and the
          baseboard button is its keyboard path. */}
      <div aria-hidden="true">
        <AlarmSettingsSection
          sink={sink}
          preview={{ shownEnabled: flipped || sequence !== opening ? enabled : !enabled, onToggle }}
        />
      </div>
      {upsell && (
        <div
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        >
          <AlarmUpsellLine upsell={upsell} onShowSettings={onShowSettings} onDone={onClose} />
        </div>
      )}
    </div>,
    document.body,
  );
}
