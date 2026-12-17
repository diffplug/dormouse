import { getToolDirtySnapshot, subscribeToToolDirty } from '../lib/tool-dirty-store';
import { setWorkspaceAlertDelivery } from '../lib/workspace-store';
import { useWorkspaceAlertPolicy } from './wall/use-workspace-alert-policy';
import { useCallback, useEffect, useRef, useState, useMemo, useLayoutEffect, useContext, useSyncExternalStore, type ReactNode, type Ref, type KeyboardEvent, type MouseEvent } from 'react';
import {
  DeviceMobileSlashIcon,
  CaretLeftIcon,
  CaretRightIcon,
  SlidersHorizontalIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  VibrateIcon,
  WrenchIcon,
} from '@phosphor-icons/react';
import { clsx } from 'clsx';
import { chromeButton, DOOR_TAB_CLASS, TERMINAL_TOP_RADIUS_CLASS, TODO_PILL_TRACKING_CLASS } from './design';
import { AlertRingInset } from './alert-ring';
import { TODO_PILL_BODY } from './TodoPillBody';
import { SettingsDialog, type TopicId } from './SettingsDialog';
import { WorkspaceAlarmSettingsDialog } from './WorkspaceAlarmSettings';
import type { AlertSink } from '../lib/alert-delivery-model';
import { SettingsPreview } from './SettingsPreview';
import { Door } from './Door';
import { OneTimeIndicator } from './OneTimeIndicator';
import { AgentSkillsIndicator } from './AgentSkillsSettings';
import { ImproveDormouseModalHost } from './wall/ImproveDormouseModal';
import { getPlatform } from '../lib/platform';
import { RetainedPagesIndicator } from './RetainedPagesIndicator';
import { DoorElementsContext, SelectedIdContext, useDialogKeyboardOwner, WorkspaceActiveContext } from './wall/wall-context';
import type { DoorChip, DooredItem } from './wall/wall-types';
import {
  DEFAULT_ACTIVITY_STATE,
  getActivitySnapshot,
  getAlertSpeechSnapshot,
  getTerminalPaneStateSnapshot,
  subscribeToActivity,
  subscribeToAlertSpeech,
  subscribeToTerminalPaneState,
  updateAlertSettings,
} from '../lib/terminal-registry';
import { deriveDisplayedSurfaceLabel } from '../lib/session-label';
import { blockedRecord } from '../lib/program-status';
import { subscribeToNetworkPolicy } from '../remote/burrow/network-policy-store';
import { takeAlarmUpsell, type AlarmUpsell } from '../lib/alarm-upsell';
import { formatLeaderGesture, getLeaderGesture, subscribeToCommandModeGesture } from '../lib/command-mode-gesture';

/** Shared by every baseboard-level button (DESIGN.md -> Navigation). */
const BASEBOARD_BUTTON_BASE_CLASS = 'h-6 shrink-0 justify-center pb-px text-sm font-medium font-mono';
const BASEBOARD_BUTTON_CLASS = chromeButton({
  kind: 'labeled',
  className: `${BASEBOARD_BUTTON_BASE_CLASS} text-muted hover:text-foreground`,
});
/** An overflow arrow hiding a ringing or TODO Door stands in for it, so it
 *  wears a Door's shape and ground — the one its alarm inset is contrast-picked
 *  for — and, like a Door, no hover wash. */
const FLAGGED_OVERFLOW_BUTTON_CLASS = chromeButton({
  kind: 'labeled',
  className: clsx(BASEBOARD_BUTTON_BASE_CLASS, DOOR_TAB_CLASS, 'rounded-b-none bg-door-bg text-door-fg hover:bg-door-bg'),
});
const SETTINGS_BUTTON_CLASS = chromeButton({
  kind: 'icon',
  className: 'h-6 w-6 shrink-0 pb-px hover:text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring',
});

/** What the Doors behind one overflow arrow owe the user. */
interface OverflowAlerts {
  ringing: number;
  todo: number;
}

/**
 * `← N more` / `N more →`. A ringing or TODO Door scrolled out of view must not
 * vanish from the baseboard, so the arrow carries a static alarm inset and a
 * TODO mark for what it hides, and says so in its name
 * (`docs/specs/layout.md` → Baseboard responsive sizing).
 */
function OverflowArrow({ direction, count, alerts, onClick, measureRef }: {
  direction: 'left' | 'right';
  count: number;
  alerts: OverflowAlerts;
  onClick?: () => void;
  /** Set on the hidden measurement copy, which the fitting pass reads. */
  measureRef?: Ref<HTMLButtonElement>;
}) {
  const flagged = alerts.ringing > 0 || alerts.todo > 0;
  const label = [
    `${count} more`,
    alerts.ringing > 0 && `${alerts.ringing} ringing`,
    alerts.todo > 0 && `${alerts.todo} TODO`,
  ].filter(Boolean).join(', ');
  const Caret = direction === 'left' ? CaretLeftIcon : CaretRightIcon;
  return (
    <button
      ref={measureRef}
      className={flagged ? FLAGGED_OVERFLOW_BUTTON_CLASS : BASEBOARD_BUTTON_CLASS}
      data-overflow-arrow={measureRef ? undefined : direction}
      aria-label={label}
      tabIndex={measureRef ? -1 : undefined}
      title={flagged ? label : undefined}
      onClick={onClick}
    >
      {direction === 'left' && <Caret size={10} weight="bold" />}
      {count} more
      {alerts.todo > 0 && <span className={`todo-pill-shell text-xs font-semibold ${TODO_PILL_TRACKING_CLASS}`}>{TODO_PILL_BODY}</span>}
      {direction === 'right' && <Caret size={10} weight="bold" />}
      {alerts.ringing > 0 && <AlertRingInset ground="door" burst={null} className={TERMINAL_TOP_RADIUS_CLASS} />}
    </button>
  );
}

/** The room the command-mode hint needs beside the right cluster: the default
 *  gesture's hint is about 240px in the app's mono, so it shows whole. */
const HINT_MIN_ROOM_PX = 270;

export interface BaseboardProps {
  items: DoorChip[];
  onReattach: (item: DooredItem) => void;
  notice?: ReactNode;
  /** The right-hand controls beside the Doors (default true): page count,
   *  notice, one-time indicator, and buttons. */
  controls?: boolean;
  /** The command-mode hint while no Door needs the room (default true); one
   *  Baseboard per Window shows it. */
  hint?: boolean;
  /** A visible Door received a primary-button press (drag-out): the item + the press
   *  point, so the Wall can start LathHost's threshold-gated external drag. Absent
   *  (constrained embedders without a Wall) leaves Doors click-only. */
  onDoorDragStart?: (item: DooredItem, press: { clientX: number; clientY: number }) => void;
}

type SettingsChoice = { dialog: 'application'; topic?: TopicId } | { dialog: 'workspace' } | { dialog: 'improve' };
type SettingsOpen = SettingsChoice & { sequence: number };

export function Baseboard({ items, onReattach, notice, controls = true, hint = true, onDoorDragStart }: BaseboardProps) {
  const { elements: doorElements, bumpVersion } = useContext(DoorElementsContext);
  const selectedId = useContext(SelectedIdContext);
  const activityStates = useSyncExternalStore(subscribeToActivity, getActivitySnapshot);
  const speechStates = useSyncExternalStore(subscribeToAlertSpeech, getAlertSpeechSnapshot);
  const { workspaceId, overrides, policy: settings } = useWorkspaceAlertPolicy();
  const terminalStates = useSyncExternalStore(subscribeToTerminalPaneState, getTerminalPaneStateSnapshot);
  const dirtyTools = useSyncExternalStore(subscribeToToolDirty, getToolDirtySnapshot);
  const leaderGesture = useSyncExternalStore(subscribeToCommandModeGesture, getLeaderGesture);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [startIndex, setStartIndex] = useState(0);
  // Measured door widths, held as *state* rather than a ref. The fitting budget
  // below runs during render, so a re-measure that only wrote a ref would leave
  // the visible row fitted against the previous widths with nothing scheduled to
  // correct it — and a SPEAKING/SPOKEN Door is materially wider than its resting
  // form, so that stale frame overflows the baseboard and persists. The equality
  // guard on write keeps this to one extra render on a real width change, rather
  // than one on every activity notification.
  const [doorWidths, setDoorWidths] = useState<number[]>([]);
  const arrowMeasureEl = useRef<HTMLButtonElement>(null);
  const rightClusterEl = useRef<HTMLDivElement>(null);
  const [rightClusterWidth, setRightClusterWidth] = useState(0);
  const layoutMetrics = useRef({ doorGap: 0, arrowWidth: 0 });
  const [settingsOpen, setSettingsOpen] = useState<SettingsOpen | null>(null);
  // Each opening is a fresh dialog: the gear can take a click while Settings
  // collapses, and that opening must neither reuse the collapsing dialog nor
  // be closed when its collapse lands.
  const settingsSequence = useRef(0);
  const openSettings = useCallback((dialog: SettingsChoice) => setSettingsOpen({ ...dialog, sequence: ++settingsSequence.current }), []);
  const closeSettings = (shown: SettingsOpen) => setSettingsOpen((current) => (current === shown ? null : current));
  const workspaceSettingsTrigger = useRef<HTMLButtonElement | null>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [settingsPreview, setSettingsPreview] = useState<{
    sink: AlertSink;
    anchor: HTMLElement;
    upsell: AlarmUpsell | null;
    sequence: number;
  } | null>(null);
  const previewSequence = useRef(0);
  const closeSettingsPreview = useCallback(() => {
    // An offer still being decided for the closed preview is then neither shown nor spent.
    previewSequence.current++;
    setSettingsPreview(null);
  }, []);
  const toggleAlarm = (sink: AlertSink, anchor: HTMLElement) => {
    const turnedOn = sink === 'speech' ? !settings.speakEnabled : !settings.pushEnabled;
    const patch = sink === 'speech' ? { speakEnabled: turnedOn } : { pushEnabled: turnedOn };
    if (workspaceId) setWorkspaceAlertDelivery(workspaceId, { ...overrides, ...patch });
    else updateAlertSettings(patch);
    const sequence = ++previewSequence.current;
    setSettingsPreview({ sink, anchor, upsell: null, sequence });
    if (!turnedOn) return;
    // The offer may wait on one Burrow status read, so the line joins the
    // preview that earned it, if that preview is still up.
    const stillShown = () => previewSequence.current === sequence;
    void takeAlarmUpsell(sink, stillShown).then((upsell) => {
      if (upsell) setSettingsPreview((shown) => shown && { ...shown, upsell });
    });
  };
  const showSettingsAt = useCallback((topic: TopicId) => openSettings({ dialog: 'application', topic }), [openSettings]);

  // Only the active Wall shows its dialogs; an inactive one keeps them open
  // for its return, as it keeps a kill prompt.
  const workspaceActive = useContext(WorkspaceActiveContext);
  const dialog = workspaceActive ? settingsOpen : null;
  // Suppress command-mode key dispatch while the Settings dialog owns the
  // keyboard, so typing a timeout doesn't trigger pane shortcuts.
  useDialogKeyboardOwner(dialog !== null);
  const openWorkspaceSettings = (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => {
    if (!workspaceId) return;
    event.preventDefault();
    event.stopPropagation();
    workspaceSettingsTrigger.current = event.currentTarget;
    closeSettingsPreview();
    openSettings({ dialog: 'workspace' });
  };
  const workspaceSettingsActions = {
    onContextMenu: openWorkspaceSettings,
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openWorkspaceSettings(event);
    },
    'aria-description': workspaceId ? 'Right-click or press Shift+F10 for workspace alert settings.' : undefined,
  };
  const workspaceSettingsHint = workspaceId ? '. Right-click for workspace alert settings.' : '';

  // Held for the window's life, so the settings preview reads the level on its
  // first frame.
  useEffect(() => subscribeToNetworkPolicy(() => {}), []);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setContainerWidth(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The right cluster's width is never available to doors, so the fitting budget
  // below subtracts it. Observed rather than measured on render: the host's
  // `notice` element is referentially stable, so it appears and disappears
  // through its own internal state without ever re-rendering this component.
  useLayoutEffect(() => {
    const el = rightClusterEl.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setRightClusterWidth(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const measureEl = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = measureEl.current;
    if (!el) return;
    const widths: number[] = [];
    for (let i = 0; i < el.children.length; i++) {
      widths.push((el.children[i] as HTMLElement).offsetWidth);
    }
    setDoorWidths(prev =>
      prev.length === widths.length && prev.every((w, i) => w === widths[i]) ? prev : widths,
    );

    // Measure layout metrics from DOM to stay in sync with CSS classes
    const container = containerRef.current;
    if (container) {
      layoutMetrics.current.doorGap = parseFloat(getComputedStyle(container).gap) || 0;
    }
    if (arrowMeasureEl.current) {
      layoutMetrics.current.arrowWidth = arrowMeasureEl.current.offsetWidth;
    }
  }, [items, activityStates, speechStates, terminalStates, dirtyTools]);

  const itemKey = useMemo(() => items.map(i => i.id).join('\0'), [items]);
  const previousItems = useRef(itemKey);

  const shortcutHint = `${formatLeaderGesture(leaderGesture)} to enter command mode`;
  const showHint = hint && items.length === 0 && containerWidth - rightClusterWidth > HINT_MIN_ROOM_PX;

  // contentRect.width already excludes container padding
  const availableWidth = containerWidth;
  let visibleCount = 0;
  let usedWidth = 0;

  const activityOf = (item: DoorChip) => activityStates.get(item.id) ?? DEFAULT_ACTIVITY_STATE;
  const overflowAlerts = (hidden: DoorChip[]): OverflowAlerts => ({
    ringing: hidden.filter((item) => activityOf(item).status === 'ALERT_RINGING').length,
    todo: hidden.filter((item) => activityOf(item).todo).length,
  });

  if (items.length > 0) {
    const widths = doorWidths;
    // Every arrow reserves the widest one's width, so what it hides never
    // changes the fit.
    const { doorGap, arrowWidth } = layoutMetrics.current;
    const hasLeftOverflow = startIndex > 0;
    const budget = availableWidth
      - (hasLeftOverflow ? arrowWidth : 0)
      - (rightClusterWidth + doorGap);

    for (let i = startIndex; i < items.length; i++) {
      const doorW = (widths[i] || 100) + (visibleCount > 0 ? doorGap : 0);
      const needsRightArrow = i + 1 < items.length;
      const rightReserve = needsRightArrow ? arrowWidth : 0;

      if (usedWidth + doorW + rightReserve > budget) break;
      usedWidth += doorW;
      visibleCount++;
    }

    // Ensure at least one door is visible
    if (visibleCount === 0 && items.length > 0) visibleCount = 1;
  }

  const endIndex = startIndex + visibleCount;
  const hiddenLeft = startIndex;
  const hiddenRight = items.length - endIndex;

  useLayoutEffect(() => {
    const changed = previousItems.current !== itemKey;
    previousItems.current = itemKey;
    const index = items.findIndex(item => item.id === selectedId);
    if (index >= 0) {
      if (index < startIndex || index >= endIndex) setStartIndex(index);
    } else if (changed) setStartIndex(0);
    // Selection/membership changes reveal the cursor; manual overflow scrolling
    // must remain free to move away from it without immediately being undone.
  }, [itemKey, selectedId]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const visibleDoors = new Map<string, HTMLElement>();
    for (const item of items.slice(startIndex, endIndex)) {
      const el = container.querySelector<HTMLElement>(`[data-door-id="${item.id}"]`);
      if (el) visibleDoors.set(item.id, el);
    }

    let changed = false;
    if (doorElements.size !== visibleDoors.size) {
      changed = true;
    } else {
      for (const [id, el] of visibleDoors) {
        if (doorElements.get(id) !== el) {
          changed = true;
          break;
        }
      }
    }

    if (!changed) return;

    doorElements.clear();
    for (const [id, el] of visibleDoors) {
      doorElements.set(id, el);
    }
    bumpVersion();
  }, [items, startIndex, endIndex, doorElements, bumpVersion]);

  // Every per-item Door prop is projected once, here: the hidden pass exists to
  // measure the visible one, so the two must draw a Door identically or the
  // widths it feeds go stale.
  const doorProps = (item: DoorChip) => {
    const activity = activityOf(item);
    return {
      title: deriveDisplayedSurfaceLabel(item.kind, item.id, item.title, terminalStates),
      browserDisplay: item.browserDisplay,
      tabCount: item.tabCount,
      toolDirty: item.kind === 'tool' && dirtyTools.get(item.id) === true,
      preview: item.preview === true,
      status: activity.status,
      todo: activity.todo,
      speechState: speechStates.get(item.id),
      phase: activity.phase,
      blockedKind: blockedRecord(activity.records)?.kind,
      episode: activity.episode ?? null,
    };
  };

  const scrollLeft = () => setStartIndex(Math.max(0, startIndex - 1));
  const scrollRight = () => setStartIndex(Math.min(items.length - 1, startIndex + 1));

  return (
    <div
      ref={containerRef}
      className="flex h-7 shrink-0 items-end gap-1.5 bg-app-bg px-1.75 pt-1"
    >
      {/* Hidden measurement pass — doors + the widest overflow arrow. Overflow
          counts are assumed single-digit, so `9` measures every arrow. */}
      <div ref={measureEl} className="absolute -left-[9999px] flex gap-1.5" aria-hidden inert>
        {items.map(item => <Door key={item.id} {...doorProps(item)} />)}
      </div>
      <div className="absolute -left-[9999px] flex" aria-hidden>
        <OverflowArrow measureRef={arrowMeasureEl} direction="right" count={9} alerts={{ ringing: 0, todo: 9 }} />
      </div>

      {showHint && (
        <span className="truncate pb-1 text-sm font-mono text-muted">
          {shortcutHint}
        </span>
      )}

      {hiddenLeft > 0 && (
        <OverflowArrow direction="left" count={hiddenLeft} alerts={overflowAlerts(items.slice(0, startIndex))} onClick={scrollLeft} />
      )}

      {items.slice(startIndex, endIndex).map(item => (
        <Door
          key={item.id}
          doorId={item.id}
          {...doorProps(item)}
          onClick={() => onReattach(item)}
          onDragPress={onDoorDragStart ? (press) => onDoorDragStart(item, press) : undefined}
        />
      ))}

      {/* One right-hand cluster. Previously the overflow arrow and the notice
          each carried their own `ml-auto`, which split the free space between
          them. The arrow keeps its per-iteration reserve in the fitting loop;
          only the always-present part below is measured, so cluster width never
          depends on the fitting result it feeds. */}
      <div className="ml-auto flex shrink-0 items-end gap-1.5">
        {hiddenRight > 0 && (
          <OverflowArrow direction="right" count={hiddenRight} alerts={overflowAlerts(items.slice(endIndex))} onClick={scrollRight} />
        )}

        {/* Always mounted, so its observer sees it empty or full. */}
        <div ref={rightClusterEl} className="flex shrink-0 items-end gap-1.5">
          {controls && <>
            <RetainedPagesIndicator count={items.filter((item) => item.livePage).length} />

            {notice}

            <AgentSkillsIndicator onOpen={() => showSettingsAt('skills')} />

            <OneTimeIndicator />

            {/* `reapsTools` stands for a desktop host: the flow writes a note and clones onto this machine. */}
            {getPlatform().reapsTools && <button
              className={`${SETTINGS_BUTTON_CLASS} mr-1.5 text-muted`}
              aria-label="Improve Dormouse"
              title="Improve Dormouse"
              aria-haspopup="dialog"
              onClick={() => openSettings({ dialog: 'improve' })}
            >
              <WrenchIcon size={16} weight="bold" />
            </button>}

            <div className="flex items-center gap-0.5">
              <button
                className={`${SETTINGS_BUTTON_CLASS} ${settings.speakEnabled ? 'text-app-fg' : 'text-muted'}`}
                aria-label="Spoken alarms"
                aria-pressed={settings.speakEnabled}
                title={`${settings.speakEnabled ? 'Disable' : 'Enable'} spoken alarms${workspaceSettingsHint}`}
                {...workspaceSettingsActions}
                data-alarm-setting="speech"
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => toggleAlarm('speech', event.currentTarget)}
              >
                {settings.speakEnabled
                  ? <SpeakerHighIcon size={16} weight="fill" />
                  : <SpeakerSlashIcon size={16} weight="bold" />}
              </button>

              <button
                className={`${SETTINGS_BUTTON_CLASS} ${settings.pushEnabled ? 'text-app-fg' : 'text-muted'}`}
                aria-label="Push notifications"
                aria-pressed={settings.pushEnabled}
                title={`${settings.pushEnabled ? 'Disable' : 'Enable'} push notifications${workspaceSettingsHint}`}
                {...workspaceSettingsActions}
                data-alarm-setting="push"
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => toggleAlarm('push', event.currentTarget)}
              >
                {settings.pushEnabled
                  ? <VibrateIcon size={16} weight="fill" />
                  : <DeviceMobileSlashIcon size={16} />}
              </button>

              <button
                className={`${SETTINGS_BUTTON_CLASS} text-muted`}
                aria-label="Settings"
                title="Settings"
                aria-haspopup="dialog"
                data-open-settings="true"
                ref={settingsButton}
                onClick={() => {
                  closeSettingsPreview();
                  openSettings({ dialog: 'application' });
                }}
              >
                <SlidersHorizontalIcon size={16} weight="bold" />
              </button>
            </div>
          </>}
        </div>
      </div>

      {settingsPreview && (
        <SettingsPreview
          key={settingsPreview.sink}
          sink={settingsPreview.sink}
          anchor={settingsPreview.anchor}
          sequence={settingsPreview.sequence}
          upsell={settingsPreview.upsell}
          onToggle={() => toggleAlarm(settingsPreview.sink, settingsPreview.anchor)}
          onShowSettings={showSettingsAt}
          onClose={closeSettingsPreview}
        />
      )}

      {dialog?.dialog === 'application' && (
        <SettingsDialog
          key={dialog.sequence}
          initialTopic={dialog.topic}
          anchorRef={settingsButton}
          onClose={() => closeSettings(dialog)}
        />
      )}
      {dialog?.dialog === 'improve' && <ImproveDormouseModalHost onClose={() => setSettingsOpen(null)} />}
      {dialog?.dialog === 'workspace' && (
        <WorkspaceAlarmSettingsDialog onClose={() => {
          setSettingsOpen(null);
          workspaceSettingsTrigger.current?.focus();
        }} />
      )}
    </div>
  );
}
