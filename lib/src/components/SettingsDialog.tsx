import { BellIcon, BroadcastIcon, FlaskIcon, GearIcon, GlobeIcon, InfoIcon, MagnifyingGlassIcon, NotepadIcon } from '@phosphor-icons/react';
import { AgentSkillsSettings } from './AgentSkillsSettings';
import { AboutSettings } from './AboutSettings';
import { SecondsField, SwitchRow } from './AlarmSettingsControls';
import { ScrollFades } from './ScrollFades';
import type { AlertSink } from '../lib/alert-delivery-model';
import { useWorkspaceAlertPolicy } from './wall/use-workspace-alert-policy';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { useAnchoredModalMotion } from './anchored-modal-motion';
import {
  ELEVATED_PANE_SHADOW,
  MODAL_OVERLAY_INSET,
  ModalCloseButton,
  ModalFrame,
  OVERLAY_MAX_HEIGHT,
} from './design';
import { ThemePicker } from './ThemePicker';
import { ShellPicker } from './ShellPicker';
import { TerminalFontSettings } from './TerminalFontSettings';
import { CommandModeGestureSettings } from './CommandModeGestureSettings';
import { NetworkSettings, RemoteControlSettings } from './NetworkSettings';
import { hostOf, useNetworkPolicy } from './remote-control-shared';
import { PushTestButton, SpeakTestButton } from './AlarmTestButtons';
import { HostedPlansLink } from './HostedEnrollment';
import { HOSTED_REFS } from '../lib/hosted-links';
import { relayRefuses, type BurrowConsoleStatus } from '../host/remote/service-protocol';
import { getBurrowStatusSnapshot, subscribeToBurrowStatus } from '../remote/burrow/burrow-status-store';
import { ManagedVoiceSection, NetworkTopicLink, useManagedVoiceOffered } from './ManagedVoiceSection';
import { getPlatform } from '../lib/platform';
import { getShellsSnapshot, subscribeToShells } from '../lib/shell-store';
import { getDelayedKillSetting, labsAvailable, setDelayedKillSetting, subscribeToLabsSettings } from '../lib/labs-settings';
import { PENDING_KILL_MS } from '../lib/pending-kills';
import {
  getAlertSettings,
  getPushDevices,
  refreshPushDevicesNow,
  subscribeToAlertSettings,
  subscribeToPushDevices,
  updateAlertSettings,
  type PushDevicesState,
} from '../lib/terminal-registry';
import { LATH_EASING, LATH_MOTION_MS } from '../lib/lath/animator';
import { motionIsInstant } from '../lib/ui-geometry';
import { SETUP_BUTTON } from '../remote/setup-copy';

const TITLE_ID = 'settings-dialog-title';

/** A picker row; `min-w-0` lets the picker's trigger truncate in a narrow dialog. */
/**
 * General's rows share one grid, labels in the first column and controls in
 * the second, so every control starts at the same edge. A row is
 * `display: contents` (`hidden` still hides it), its label and control the
 * grid's cells; a hint under a control takes {@link GENERAL_HINT}.
 */
const GENERAL_GRID = 'grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5 text-sm text-foreground';
const PICKER_ROW = 'contents';

/**
 * The "Push will be sent to …" line. Every state names a cause, because a push
 * that silently goes nowhere is indistinguishable from one that is broken.
 * `no-burrow` covers two of those causes, which is why `remoteControlBelow` is a
 * separate argument — see the comment on that branch below. The network
 * policy's Nothing, which sends none, is the caller's line (`AlarmSettingsSection`).
 *
 * A Relay that refuses this Burrow is checked first, from the Burrow's own
 * status: the Burrow then asks it nothing (`relayRefuses`), so the list reads
 * `no-burrow` — or `error`, from a fetch that met the refusal before it
 * latched — and neither names why no push is sent.
 *
 * The list is deliberately scoped to *this* machine, not the account: the ACL
 * that authorizes these devices lives on the Burrow and never on the Relay
 * (`docs/specs/remote-security-model.md`), so there is no account-wide device
 * list to show and the copy must not imply one.
 */
function describePushTargets(
  push: PushDevicesState,
  burrow: BurrowConsoleStatus | null,
  remoteControlBelow: boolean,
  preview: boolean,
): ReactNode {
  if (burrow && relayRefuses(burrow.connection)) return describeRefusal(burrow, remoteControlBelow, preview);
  if (push.status === 'loading') return 'Looking for phones…';
  if (push.status === 'error') return 'Could not reach the Relay to list phones.';
  // The preview never shows Remote control, so it also omits "below".
  // `no-burrow` covers two builds: one whose Burrow service simply has not enrolled,
  // and one with no Burrow service at all (`push-devices.ts` — the website leaves
  // it here forever). Only the first has Network's Remote control choices beneath this
  // line, because the second is exactly where that section renders nothing, so
  // "below" has to key on the same seam the section gates on rather than on
  // `no-burrow`.
  if (push.status === 'no-burrow') {
    return remoteControlBelow
      ? `${SETUP_BUTTON} in Remote control below to get push notifications on your phone.`
      // The fact alone: the preview's live line below it carries the action.
      : 'No phone is paired with this computer, so no push is sent.';
  }
  // Reached both before anything is paired and right after a pairing, so it
  // must read as true in each: not "nothing is paired" (the phone may well be
  // there), and not an instruction to go tap something on a phone that does not
  // exist yet. Naming the app and the setting is what makes it actionable once
  // there is a phone to act on.
  if (push.devices.length === 0) {
    return 'No paired phone has turned push notifications on in Dormouse Pocket yet.';
  }
  return `Push will be sent to ${push.devices.map((device) => device.label).join(', ')}`;
}

/**
 * Why a refusing Relay sends no push, and the way back: the plans for an
 * account with none, otherwise enrolling again under the persistent Relay's
 * heading in Remote control. A self-host build's line never names Hosted. The
 * inert preview carries no plans link of its own; its live line may.
 */
function describeRefusal(status: BurrowConsoleStatus, remoteControlBelow: boolean, preview: boolean): ReactNode {
  const where = remoteControlBelow ? 'below' : 'in Settings → Remote control';
  if (status.relayMode === 'self-host') {
    return `${hostOf(status.relayOrigin)} no longer accepts this computer, so no push is sent. ` +
      `Disconnect and enroll it again under Persistent Relay ${where}.`;
  }
  if (status.connection === 'not-entitled') {
    const sentence = 'Your account has no Hosted plan, so no push is sent.';
    return preview ? sentence : <>{sentence} <HostedPlansLink from={HOSTED_REFS.settingsPush} /></>;
  }
  return `This computer was removed from your Hosted account, so no push is sent. ` +
    `Enroll it again under Hosted Relay ${where}.`;
}

const TOPICS = [
  { id: 'general', label: 'General', icon: GearIcon, groups: ['theme', 'font', 'shell', 'commandMode'] },
  { id: 'notifications', label: 'Notifications', icon: BellIcon, groups: ['speech', 'push', 'inactivity'] },
  { id: 'network', label: 'Network', icon: GlobeIcon, groups: ['network'] },
  { id: 'remote', label: 'Remote control', icon: BroadcastIcon, groups: ['phones'] },
  { id: 'skills', label: 'Agent skills', icon: NotepadIcon, groups: ['agentSkills'] },
  { id: 'labs', label: 'Labs', icon: FlaskIcon, groups: ['delayedKill'] },
  { id: 'about', label: 'About', icon: InfoIcon, groups: ['about'] },
] as const;
export type TopicId = typeof TOPICS[number]['id'];
type GroupId = typeof TOPICS[number]['groups'][number];
/** Search matches a group by its topic's label as well as its own text. */
const TOPIC_LABEL_OF = Object.fromEntries(
  TOPICS.flatMap((topic) => topic.groups.map((group) => [group, topic.label.toLocaleLowerCase()])),
) as Record<GroupId, string>;

/** Where a chosen topic's heading lands below the scroller's top: its `py-4`. */
export const TOPIC_GAP_PX = 16;
/** A consistent pace, unlike the browser's native smooth scrolling: a travel,
 *  so the panes' duration, on their curve. */
export const SETTINGS_SCROLL_MS = LATH_MOTION_MS;
/** How long a dialog opened at a topic keeps it in view while the sections above it fill in. */
const SETTLE_MS = 2000;

/** Search the mounted controls themselves so descriptions, options, and live
 * command/device names have no second copy to drift. Hidden groups stay mounted
 * to preserve drafts and in-flight actions when navigating or searching. */
function useSettingsSearch(content: React.RefObject<HTMLDivElement | null>) {
  const [index, setIndex] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const refresh = () => {
      const next: Record<string, string> = {};
      element.querySelectorAll<HTMLElement>('[data-setting]').forEach((group) => {
        const words: string[] = [];
        const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) words.push(walker.currentNode.textContent ?? '');
        group.querySelectorAll('[aria-label], [placeholder]').forEach((control) => {
          words.push(control.getAttribute('aria-label') ?? '', control.getAttribute('placeholder') ?? '');
        });
        next[group.dataset.setting!] = words.join(' ').trim().toLocaleLowerCase();
      });
      setIndex((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(element, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['aria-label', 'placeholder'],
    });
    return () => observer.disconnect();
  }, [content]);
  return index;
}

/** A topic and its heading; `children` given as a function places the heading itself. */
function TopicSection({ id, hidden, children }: {
  id: TopicId;
  hidden: boolean;
  children: React.ReactNode | ((heading: React.ReactNode) => React.ReactNode);
}) {
  const heading = (
    <h3 id={`settings-heading-${id}`} className="text-sm font-semibold text-foreground">
      {TOPICS.find((topic) => topic.id === id)!.label}
    </h3>
  );
  return (
    <section
      id={`settings-topic-${id}`}
      role="region"
      data-settings-topic={id}
      aria-labelledby={`settings-heading-${id}`}
      hidden={hidden}
      className="mb-10 last:mb-0"
    >
      {/* No rules inside a topic: groups part by space alone. */}
      {typeof children === 'function'
        ? children(heading)
        : <>{heading}<div className="mt-3 flex flex-col gap-6">{children}</div></>}
    </section>
  );
}

/** App-global settings, opened at `initialTopic` (the top by default),
 *  expanding out of `anchorRef` and collapsing back into it. */
export function SettingsDialog({ onClose: onClosed, initialTopic, anchorRef }: {
  onClose: () => void;
  initialTopic?: TopicId;
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const noAnchor = useRef<HTMLElement>(null);
  const onClose = useAnchoredModalMotion(surfaceRef, anchorRef ?? noAnchor, onClosed);
  const settings = useSyncExternalStore(subscribeToAlertSettings, getAlertSettings);
  const shellState = useSyncExternalStore(subscribeToShells, getShellsSnapshot);
  const delayedKill = useSyncExternalStore(subscribeToLabsSettings, getDelayedKillSetting);
  const searchRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollFrame = useRef<number | null>(null);
  // The topic picked by a click, key, or opening, highlighted until the user
  // scrolls or moves focus into the content: following its scroll would walk the highlight through every topic
  // passed, and a short final topic can never reach the reading edge.
  const chosen = useRef<TopicId | null>(null);
  const [topic, setTopic] = useState<TopicId>('general');
  const [hoveredTopic, setHoveredTopic] = useState<TopicId | null>(null);
  const [above, setAbove] = useState(false);
  const [below, setBelow] = useState(false);
  const [query, setQuery] = useState('');

  // VS Code owns the theme and has its own picker, so Dormouse offers none
  // there. Every other burrow sets its theme here rather than in burrow chrome.
  const showTheme = !getPlatform().hostOwnsTheme;

  // Same for the shell, plus: with nothing to switch between there is nothing
  // to offer. That also covers every host whose adapter detects no shells and
  // every burrow that never seeds the store (fake = 1, remote = 0).
  const showShell = !getPlatform().hostOwnsShells && shellState.shells.length >= 2;
  const index = useSettingsSearch(contentRef);
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const searching = terms.length > 0;
  const matches = (group: GroupId) =>
    terms.every((term) => `${group} ${TOPIC_LABEL_OF[group]} ${index[group] ?? ''}`.includes(term));
  // A topic shows once one of its groups renders matching text, so the host
  // gates in the JSX below are the only ones.
  const visibleTopics = TOPICS.filter((item) => item.groups.some((group) => index[group] && matches(group)));
  const visible = (id: TopicId) => visibleTopics.some((item) => item.id === id);
  const highlighted = hoveredTopic ?? topic;
  const visibleTopicIds = visibleTopics.map((item) => item.id).join(',');

  const followScroll = useCallback(() => {
    const content = contentRef.current;
    if (!content) return;
    setAbove(content.scrollTop > 1);
    setBelow(content.scrollHeight - content.clientHeight - content.scrollTop > 1);
    const sections = [...content.querySelectorAll<HTMLElement>('[data-settings-topic]:not([hidden])')];
    if (!sections.length || chosen.current) return;
    // Follow the heading at the reading edge. The final short section cannot
    // reach that edge, so reaching the bottom selects it explicitly.
    const edge = content.getBoundingClientRect().top + TOPIC_GAP_PX + 1;
    const atBottom = content.scrollTop > 0 && content.scrollTop + content.clientHeight >= content.scrollHeight - 1;
    let current = sections[0];
    for (const section of sections) {
      if (atBottom || section.getBoundingClientRect().top <= edge) current = section;
    }
    setTopic(current.dataset.settingsTopic as TopicId);
  }, []);

  // `data-topic-scrolling` marks the scroller while a topic animation owns it,
  // so a story can wait for its final frame rather than guess at it.
  const cancelScroll = useCallback(() => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
    delete contentRef.current?.dataset.topicScrolling;
  }, []);
  /** The topic opened at, held in view until `until` while the sections above it fill in. */
  const settling = useRef<{ id: TopicId; until: number } | null>(null);
  const takeOverScroll = useCallback(() => {
    settling.current = null;
    chosen.current = null;
    cancelScroll();
  }, [cancelScroll]);

  const scrollToTopic = useCallback((id: TopicId | null) => {
    cancelScroll();
    const content = contentRef.current;
    const section = id ? content?.querySelector<HTMLElement>(`[data-settings-topic="${id}"]`) : null;
    if (!content || (id && !section)) return;
    const from = content.scrollTop;
    const started = performance.now();
    // Ease-out, so a topic chosen mid-scroll sets off at speed from where the last one left off.
    const duration = motionIsInstant() ? 0 : SETTINGS_SCROLL_MS;
    const step = (now: number) => {
      // Re-read the destination while animating: fonts and live settings can
      // move it. Once done, later layout changes must not pull the reader back.
      // Rects shrink under the open's scale; scroll offsets do not.
      const box = content.getBoundingClientRect();
      const scale = box.height > 0 && content.offsetHeight > 0 ? content.offsetHeight / box.height : 1;
      const destination = section
        ? content.scrollTop + (section.getBoundingClientRect().top - box.top) * scale - TOPIC_GAP_PX
        : 0;
      const to = Math.max(0, Math.min(destination, content.scrollHeight - content.clientHeight));
      const progress = duration ? Math.min((now - started) / duration, 1) : 1;
      content.scrollTo({ top: from + (to - from) * LATH_EASING(progress), behavior: 'instant' });
      if (progress < 1) scrollFrame.current = requestAnimationFrame(step);
      else cancelScroll();
    };
    if (!duration) return step(started);
    content.dataset.topicScrolling = '';
    scrollFrame.current = requestAnimationFrame(step);
  }, [cancelScroll]);

  // Choosing a topic or searching takes over from an opened-at topic's hold.
  const chooseTopic = (id: TopicId) => {
    settling.current = null;
    chosen.current = id;
    setTopic(id);
    scrollToTopic(id);
  };
  // A search can hide the topic its link names, so the link clears it first.
  const showNetwork = () => {
    setQuery('');
    chooseTopic('network');
  };

  useLayoutEffect(() => {
    followScroll();
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      followScroll();
      // A status read landing in a section above the opened topic would push
      // it away once its scroll has finished.
      const target = settling.current;
      if (target && scrollFrame.current === null && performance.now() < target.until) scrollToTopic(target.id);
    });
    observer.observe(content);
    content.querySelectorAll('[data-settings-topic]').forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, [followScroll, scrollToTopic, visibleTopicIds]);

  useEffect(() => cancelScroll, [cancelScroll]);

  // Opened at a topic: go there once it shows, which waits for the search
  // index, since every section is hidden on the first frame. Once only, so the
  // reader is never pulled back.
  const pendingTopic = useRef(initialTopic);
  useEffect(() => {
    const id = pendingTopic.current;
    if (!id || !visibleTopicIds.split(',').includes(id)) return;
    pendingTopic.current = undefined;
    settling.current = { id, until: performance.now() + SETTLE_MS };
    chosen.current = id;
    setTopic(id);
    scrollToTopic(id);
  }, [visibleTopicIds, scrollToTopic]);

  return (
    <ModalFrame
      titleId={TITLE_ID}
      layer="app"
      padding="none"
      overlayClassName={MODAL_OVERLAY_INSET}
      className={`${OVERLAY_MAX_HEIGHT.modal} flex h-[36rem] w-full max-w-[48rem] flex-col overflow-hidden`}
      style={{ boxShadow: ELEVATED_PANE_SHADOW }}
      initialFocusRef={searchRef}
      surfaceRef={surfaceRef}
      onOutsideClick={onClose}
      onEscape={onClose}
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
        <h2 id={TITLE_ID} className="shrink-0 text-sm font-semibold text-foreground">
          Settings
        </h2>
        <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded border border-input-border bg-input-bg px-2 py-1.5 text-muted focus-within:outline focus-within:outline-focus-ring">
          <MagnifyingGlassIcon size={14} className="shrink-0" aria-hidden />
          <input
            ref={searchRef}
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setHoveredTopic(null);
              takeOverScroll();
              scrollToTopic(null);
            }}
            className="min-w-0 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted"
          />
        </label>
        <ModalCloseButton onClick={onClose} />
      </div>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Settings topics"
          className="w-12 shrink-0 overflow-y-auto border-r border-border bg-app-bg px-1 py-3 sm:w-40 sm:px-2"
        >
          {visibleTopics.map(({ id, label, icon: Icon }, position) => (
            <button
              key={id}
              type="button"
              title={label}
              aria-current={highlighted === id ? 'location' : undefined}
              aria-controls={`settings-topic-${id}`}
              // Only a click chooses: hover would scroll away from the topic
              // picked as the pointer crosses the others on its way out.
              onClick={() => chooseTopic(id)}
              onKeyDown={(event) => {
                const count = visibleTopics.length;
                const next = event.key === 'ArrowDown' ? (position + 1) % count
                  : event.key === 'ArrowUp' ? (position + count - 1) % count
                  : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
                if (next === null) return;
                event.preventDefault();
                setHoveredTopic(null);
                chooseTopic(visibleTopics[next].id);
                // The nav's buttons are exactly `visibleTopics`, in order.
                (event.currentTarget.parentElement!.children[next] as HTMLElement).focus({ preventScroll: true });
              }}
              className={`mb-1 flex w-full items-center gap-2 rounded px-2 py-2 text-left text-sm focus-visible:outline focus-visible:outline-focus-ring ${highlighted === id
                ? 'bg-header-active-bg text-header-active-fg'
                : 'text-app-fg hover:bg-foreground/10'}`}
            >
              <Icon size={16} className="shrink-0" aria-hidden />
              <span className="sr-only sm:not-sr-only">{label}</span>
            </button>
          ))}
        </nav>
        <div className="relative flex min-w-0 flex-1 flex-col">
          <div
            id="settings-content"
            ref={contentRef}
            onPointerOver={(event) => {
              if (event.pointerType !== 'mouse') return;
              // The gap between two sections keeps the last one, so crossing it
              // does not flash the scroll-followed topic.
              const section = (event.target as Element).closest<HTMLElement>('[data-settings-topic]');
              if (section) setHoveredTopic(section.dataset.settingsTopic as TopicId);
            }}
            onPointerLeave={() => setHoveredTopic(null)}
            onScroll={followScroll}
            // The user's own input takes over from a chosen topic, as does focus
            // arriving from the rail by Tab, which the browser scrolls to.
            onWheel={takeOverScroll}
            onPointerDown={takeOverScroll}
            onKeyDown={takeOverScroll}
            onFocus={takeOverScroll}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain scroll-smooth px-3 py-4 break-words sm:px-6 [&_label]:flex-wrap"
          >
            {searching && (
              <div role="status" className="mb-4 text-sm text-muted">
                {visibleTopics.length ? 'Search results' : 'No settings found.'}
              </div>
            )}
            <TopicSection id="general" hidden={!visible('general')}>
              <div className={GENERAL_GRID}>
                {showTheme && (
                  <section data-setting="theme" hidden={!matches('theme')} className={PICKER_ROW}>
                    <span>Theme:</span>
                    <div className="flex min-w-0">
                      <ThemePicker variant="row" offerStore={getPlatform().offersThemeStore === true} />
                    </div>
                  </section>
                )}
                <section data-setting="font" hidden={!matches('font')} className={PICKER_ROW}>
                  <TerminalFontSettings />
                </section>
                {showShell && (
                  <section data-setting="shell" hidden={!matches('shell')} className={PICKER_ROW}>
                    <span>Shell:</span>
                    <div className="flex min-w-0">
                      <ShellPicker onSelect={onClose} />
                    </div>
                  </section>
                )}
                <section data-setting="commandMode" hidden={!matches('commandMode')} className={PICKER_ROW}>
                  <CommandModeGestureSettings />
                </section>
              </div>
            </TopicSection>
            <TopicSection id="notifications" hidden={!visible('notifications')}>
              <div data-setting="speech" hidden={!matches('speech')}>
                <AlarmSettingsSection sink="speech" onShowNetwork={showNetwork} />
              </div>
              <div data-setting="push" hidden={!matches('push')}>
                <AlarmSettingsSection sink="push" onShowNetwork={showNetwork} />
              </div>
              <section data-setting="inactivity" hidden={!matches('inactivity')}>
                <SecondsField
                  label="Away after:"
                  valueMs={settings.inactivityTimeoutMs}
                  onCommit={(inactivityTimeoutMs) => updateAlertSettings({ inactivityTimeoutMs })}
                />
                <div className="mt-1 text-sm leading-relaxed text-muted">
                  With no typing, mouse, or scrolling in Dormouse for this long, you count as away.
                </div>
              </section>
            </TopicSection>
            <TopicSection id="network" hidden={!visible('network')}>
              {(heading) => (
                <div data-setting="network" hidden={!matches('network')}>
                  <NetworkSettings heading={heading} />
                </div>
              )}
            </TopicSection>
            {/* Remote control stays below push, whose `no-burrow` and refusal copy say "below". */}
            <TopicSection id="remote" hidden={!visible('remote')}>
              <div data-setting="phones" hidden={!matches('phones')}>
                <RemoteControlSettings onShowNetwork={showNetwork} />
              </div>
            </TopicSection>
            {getPlatform().agentSkills && (
              <TopicSection id="skills" hidden={!visible('skills')}>
                <section data-setting="agentSkills" hidden={!matches('agentSkills')}>
                  <AgentSkillsSettings />
                </section>
              </TopicSection>
            )}
            {labsAvailable() && (
              <TopicSection id="labs" hidden={!visible('labs')}>
                <section data-setting="delayedKill" hidden={!matches('delayedKill')}>
                  <SwitchRow label="No-confirm delayed kill" on={delayedKill} onChange={setDelayedKillSetting} />
                  <div className="mt-1 text-sm leading-relaxed text-muted">
                    Closing something that would ask first closes it at once instead, and keeps
                    it running for {PENDING_KILL_MS / 1000} seconds in the corner, where a click brings it back.
                  </div>
                </section>
              </TopicSection>
            )}
            <TopicSection id="about" hidden={!visible('about')}>
              <section data-setting="about" hidden={!matches('about')}>
                <AboutSettings onShowNetwork={showNetwork} />
              </section>
            </TopicSection>
          </div>
          <ScrollFades above={above} below={below} />
        </div>
      </div>
    </ModalFrame>
  );
}

/**
 * Shared by the full dialog and the brief, inert baseboard confirmation.
 * `onShowNetwork` is the dialog's way to its Network topic, which the lines
 * naming the network policy's Nothing link to.
 */
export function AlarmSettingsSection({ sink, preview, onShowNetwork }: {
  sink: AlertSink;
  /** The baseboard preview: its switch draws `shownEnabled` and flips the setting as the baseboard button does. */
  preview?: { shownEnabled: boolean; onToggle: () => void };
  onShowNetwork?: () => void;
}) {
  // The dialog edits application defaults; only the baseboard preview shows the Workspace's effective value.
  const isPreview = preview !== undefined;
  const { policy: settings } = useWorkspaceAlertPolicy(isPreview);
  const hasBurrowService = getPlatform().burrow !== undefined;
  const managedVoiceOffered = useManagedVoiceOffered();
  // Under Nothing the service sends no push and managed voice asks nothing
  // (`docs/specs/remote-network.md` -> "Policy"), so both lines say why.
  const networkOff = useNetworkPolicy()?.level === 'nothing';

  // The brief preview uses the cached list: refreshing immediately publishes
  // loading, and the bridge reply may arrive after the preview has faded away.
  useEffect(() => {
    if (sink === 'push' && !isPreview) refreshPushDevicesNow();
  }, [sink, isPreview]);

  return sink === 'speech' ? (
    <>
      <AlarmSinkSection
        switchLabel="Speak out loud if not attended"
        delayLabel="Delay before speaking:"
        preview={preview}
        enabled={preview?.shownEnabled ?? settings.speakEnabled}
        delayMs={settings.speakDelayMs}
        onToggle={(speakEnabled) => updateAlertSettings({ speakEnabled })}
        onCommitDelay={(speakDelayMs) => updateAlertSettings({ speakDelayMs })}
        action={preview ? null : <SpeakTestButton />}
      >
        {/* Only a build with Hosted mode has the port, so without one it names no Hosted. */}
        {!managedVoiceOffered ? (
          'Uses your browser or system voice.'
        ) : networkOff ? (
          <>
            Natural Voice is off while networking is, so alerts use your browser or system voice. Turn it
            on in <NetworkTopicLink onShow={onShowNetwork} />.
          </>
        ) : (
          'Uses Natural Voice when turned on below, otherwise your browser or system voice.'
        )}
      </AlarmSinkSection>
      {preview ? null : (
        <div>
          <ManagedVoiceSection onShowNetwork={onShowNetwork} />
        </div>
      )}
    </>
  ) : (
    <AlarmSinkSection
      switchLabel="Send push notification if not attended"
      delayLabel="Delay before push:"
      preview={preview}
      enabled={preview?.shownEnabled ?? settings.pushEnabled}
      delayMs={settings.pushDelayMs}
      onToggle={(pushEnabled) => updateAlertSettings({ pushEnabled })}
      onCommitDelay={(pushDelayMs) => updateAlertSettings({ pushDelayMs })}
      action={preview ? null : <PushTestButton />}
    >
      {networkOff ? (
        <>Push is off while networking is. Turn it on in <NetworkTopicLink onShow={onShowNetwork} />.</>
      ) : (
        <PushTargets remoteControlBelow={hasBurrowService && !isPreview} preview={isPreview} />
      )}
    </AlarmSinkSection>
  );
}

/**
 * {@link describePushTargets} over the live stores: its own component so only
 * the push sink, not speech, keeps the Burrow status polled.
 */
function PushTargets({ remoteControlBelow, preview }: { remoteControlBelow: boolean; preview: boolean }) {
  const push = useSyncExternalStore(subscribeToPushDevices, getPushDevices);
  const burrow = useSyncExternalStore(subscribeToBurrowStatus, getBurrowStatusSnapshot);
  return describePushTargets(push, burrow.kind === 'ready' ? burrow.status : null, remoteControlBelow, preview);
}

/**
 * One alarm sink: a switch that gates an indented delay field, with optional
 * explanatory text under it. Speech and push are the same shape, so the layout
 * and the dimming rule have one implementation rather than two that drift.
 */
function AlarmSinkSection({
  preview,
  switchLabel,
  delayLabel,
  enabled,
  delayMs,
  onToggle,
  onCommitDelay,
  children,
  action,
}: {
  preview?: { onToggle: () => void };
  switchLabel: string;
  delayLabel: string;
  enabled: boolean;
  delayMs: number;
  onToggle: (next: boolean) => void;
  onCommitDelay: (ms: number) => void;
  children?: React.ReactNode;
  /**
   * A "try it now" control. Rendered *outside* the dimming below, and never
   * disabled by the switch: checking that the speakers work — or that the phone
   * buzzes — is most useful before committing to the alarm, and an alarm you
   * cannot observe until 3am is one you cannot trust.
   */
  action?: React.ReactNode;
}) {
  return (
    <section>
      {/* The preview's switch takes a click but never the keyboard, which stays with the terminal. */}
      <SwitchRow label={switchLabel} on={enabled} onChange={preview ? preview.onToggle : onToggle} tabIndex={preview ? -1 : undefined} />
      <div inert={preview !== undefined}>
        {/* Off greys the field alone: the explanation stays readable, since it
            is what decides whether to turn the switch on. */}
        <div className="mt-2">
          <SecondsField
            label={delayLabel}
            valueMs={delayMs}
            disabled={!enabled}
            onCommit={onCommitDelay}
          />
          {children ? (
            <div className="mt-1 text-sm leading-relaxed text-muted">{children}</div>
          ) : null}
        </div>
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
    </section>
  );
}
