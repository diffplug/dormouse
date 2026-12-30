import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import type { DormouseTheme } from '../lib/themes';
import { OVERLAY_MAX_HEIGHT_VAR } from '../components/design';
import { SettingsDialog, SETTINGS_SCROLL_MS, TOPIC_GAP_PX, type TopicId } from '../components/SettingsDialog';
import { WorkspaceIdContext } from '../components/wall/wall-context';
import { enrolledStatus, SELF_HOST_UNENROLLED_STATUS, UNENROLLED_STATUS } from '../host/remote/test-burrow-link';
import type { BuildStamp } from '../lib/build-info';
import type { AgentSkillStatus } from '../lib/platform/types';
import type { BurrowConsoleStatus } from '../host/remote/service-protocol';
import { networkPolicyResult, nothingPolicy } from '../remote/network-policy';
import { _resetCommandModeGestureForTesting, getLeaderGesture, setCommandModeGestureSetting } from '../lib/command-mode-gesture';

/** The dialog renders into `document.body`, outside `canvasElement`
 *  (docs/specs/layout.md → "Selection overlay"), so play queries scope to the
 *  document body. */
function dialog(canvasElement: HTMLElement) {
  return within(canvasElement.ownerDocument.body);
}

/**
 * The app-global Settings dialog, normally opened from the far right of the
 * baseboard. Rendering the dialog directly keeps these stories about its own
 * content — topics, search, and settings — rather
 * than about the button that opens it (`Baseboard.stories.tsx` covers that).
 * Everything below the theme row is driven by story `parameters`, since the
 * rule set, the settings, and the push-device list are app-global stores rather
 * than props.
 */
function DialogStory({ initialTopic }: { initialTopic?: TopicId }) {
  const [open, setOpen] = useState(true);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open settings</button>
    {open && <WorkspaceIdContext.Provider value="settings-story">
      <SettingsDialog initialTopic={initialTopic} onClose={() => setOpen(false)} />
    </WorkspaceIdContext.Provider>}
  </>;
}

type Body = ReturnType<typeof dialog>;

function contentsButton(body: Body, name: string) {
  return within(body.getByRole('navigation', { name: 'Settings topics' })).getByRole('button', { name });
}

function selectTopic(name: string) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => clickTopic(dialog(canvasElement), name);
}

/** Clicks a contents entry and waits out the smooth scroll it starts. */
async function clickTopic(body: Body, name: string) {
  await userEvent.click(contentsButton(body, name));
  await waitForTopicScroll(body.getByRole('region', { name }));
}

async function waitForTopicScroll(section: HTMLElement) {
  const content = section.parentElement!;
  // Wait for the animation's own final frame: a scrollTop near the topic is
  // not done, and stopping there lands up to a pixel short on some runs.
  await waitFor(() => expect(content).not.toHaveAttribute('data-topic-scrolling'), { timeout: SETTINGS_SCROLL_MS + 2000 });
  const desired = content.scrollTop + section.getBoundingClientRect().top - content.getBoundingClientRect().top - TOPIC_GAP_PX;
  const clamped = Math.max(0, Math.min(desired, content.scrollHeight - content.clientHeight));
  await expect(Math.abs(content.scrollTop - clamped)).toBeLessThan(1);
}

const meta: Meta<typeof DialogStory> = {
  title: 'Modals/SettingsDialog',
  component: DialogStory,
  parameters: {
    primedWorkspaces: { workspaces: [{ id: 'settings-story', name: 'Development' }] },
  },
};

export default meta;
type Story = StoryObj<typeof DialogStory>;

/** A fresh install: speech off. */
export const Default: Story = {
  parameters: {
    primedAlertSettings: {},
  },
};

/** The Notifications topic at its defaults. */
export const WithRules: Story = {
  play: selectTopic('Notifications'),
  parameters: {
    primedAlertSettings: {},
  },
};

/** Fan-out: several phones have turned push on, so all of them are named. */
export const PushManyDevices: Story = {
  play: selectTopic('Notifications'),
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: {
      status: 'ready',
      devices: [
        { label: 'iPhone Safari' },
        { label: 'iPad' },
        { label: 'Pixel Chrome' },
      ],
    },
  },
};

/**
 * Push on but nothing subscribed — the state a user lands in before installing
 * Pocket to their Home Screen. It must say so rather than look broken.
 */
export const PushNoDevices: Story = {
  play: selectTopic('Notifications'),
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: { status: 'ready', devices: [] },
  },
};

/** No Burrow service in this build at all — the website. Nothing renders below,
 *  so the copy must not point there. Paired with `PushNotEnrolled`. */
export const PushNoBurrow: Story = {
  play: selectTopic('Notifications'),
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: { status: 'no-burrow', devices: [] },
  },
};

/**
 * The other `no-burrow`: a build that *does* have a Burrow service, which simply has
 * not enrolled. Same push status as `PushNoBurrow`, but here the Network
 * section renders beneath — so this is the one whose copy may say "below", and
 * the pair is what keeps that word honest.
 */
export const PushNotEnrolled: Story = {
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: { status: 'no-burrow', devices: [] },
    primedBurrow: { status: UNENROLLED_STATUS },
  },
  play: async ({ canvasElement }) => {
    await selectTopic('Notifications')({ canvasElement });
    await dialog(canvasElement).findByText(/Pair with Pocket in Remote control below to get push notifications/);
  },
};

/** An enrolled Hosted build whose relay socket is in `connection`. */
function hostedEnrolled(connection: BurrowConsoleStatus['connection']): BurrowConsoleStatus {
  return { ...UNENROLLED_STATUS, enrolled: true, serving: true, burrowId: 'burrow-6f1c2a90', connection };
}

/**
 * The Relay refused this Burrow because its account has no Hosted plan. The
 * Burrow asks a refusing Relay nothing, so the device list is no help; the
 * line says why from the Burrow's status and links the plans.
 */
export const PushNotEntitled: Story = {
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: { status: 'no-burrow', devices: [] },
    primedBurrow: { status: hostedEnrolled('not-entitled') },
  },
  play: async ({ canvasElement }) => {
    await selectTopic('Notifications')({ canvasElement });
    const body = dialog(canvasElement);
    await body.findByText(/no Hosted plan, so no push is sent/);
    await expect(within(body.getByRole('region', { name: 'Notifications' })).getByRole('button', { name: 'See Hosted plans' })).toBeVisible();
  },
};

/** This computer was removed from its Hosted account: enrolling again, below, is the way back. */
export const PushRemoved: Story = {
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: { status: 'no-burrow', devices: [] },
    primedBurrow: { status: hostedEnrolled('removed') },
  },
  play: async ({ canvasElement }) => {
    await selectTopic('Notifications')({ canvasElement });
    await dialog(canvasElement).findByText(/Enroll it again under Hosted Relay below/);
  },
};

/** The self-host Relay refused: the line names it, and never Hosted. */
export const PushSelfHostRemoved: Story = {
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: { status: 'no-burrow', devices: [] },
    primedBurrow: { status: enrolledStatus({ connection: 'removed' }) },
  },
  play: async ({ canvasElement }) => {
    await selectTopic('Notifications')({ canvasElement });
    await dialog(canvasElement).findByText(/no longer accepts this computer/);
  },
};

/**
 * Opened at a topic, as the Baseboard preview's live line opens it: the dialog
 * scrolls there once the topic shows, and holds it while Remote control's
 * status read fills the sections above.
 */
export const OpensAtNetwork: Story = {
  args: { initialTopic: 'network' },
  parameters: {
    primedAlertSettings: { pushEnabled: true },
    primedPushDevices: { status: 'no-burrow', devices: [] },
    primedBurrow: { status: UNENROLLED_STATUS },
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    const network = await body.findByRole('region', { name: 'Network' });
    await waitForTopicScroll(network);

    // A section above it growing late, as a status read landing does, is
    // followed for a moment, until the reader's own input. Scroll anchoring,
    // where a browser has it, would follow it anyway, so it is off here.
    const content = network.parentElement!;
    content.style.overflowAnchor = 'none';
    const offset = () => network.getBoundingClientRect().top - content.getBoundingClientRect().top - TOPIC_GAP_PX;
    const general = body.getByRole('region', { name: 'General' });
    const grow = (px: number) => { general.style.minHeight = `${general.offsetHeight + px}px`; };
    grow(200);
    await waitFor(() => expect(content).not.toHaveAttribute('data-topic-scrolling'), { timeout: SETTINGS_SCROLL_MS + 2000 });
    await waitFor(() => expect(Math.abs(offset())).toBeLessThan(1), { timeout: SETTINGS_SCROLL_MS + 2000 });
    fireEvent.wheel(content);
    grow(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(content).not.toHaveAttribute('data-topic-scrolling');
    await expect(offset()).toBeGreaterThan(100);
    general.style.minHeight = '';
    content.style.overflowAnchor = '';
    content.scrollTo({ top: content.scrollTop + offset(), behavior: 'instant' });
  },
};

/**
 * Non-default timings, proving every number field renders the stored value
 * rather than a hardcoded one.
 */
export const CustomTimings: Story = {
  play: selectTopic('Notifications'),
  parameters: {
    primedAlertSettings: {
      inactivityTimeoutMs: 45_000,
      speakEnabled: true,
      speakDelayMs: 5_000,
      pushDelayMs: 90_000,
    },
  },
};

/** Opens the picker whose trigger matches `name`, inside the dialog.
 *
 *  Storybook's `play` runs before the snapshot, but the menu positions itself
 *  from a measured trigger rect — one commit later. Settle before returning so
 *  Selfie never captures the pre-measurement frame. */
function openPickerMenu(name: RegExp) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    await userEvent.click(dialog(canvasElement).getByRole('button', { name }));
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
}

/**
 * The theme dropdown open. It renders `position: fixed` off the trigger rect
 * rather than absolutely, because the dialog surface is `overflow-y-auto` and
 * would otherwise clip the menu.
 */
export const ThemeMenuOpen: Story = {
  parameters: {
    primedAlertSettings: {},
  },
  play: openPickerMenu(/^Theme:/),
};

/**
 * The same menu with enough themes to overflow. The viewport clamp is what
 * keeps a long list from running off the bottom of the window — it is
 * `position: fixed`, so anything below the fold would be unreachable.
 */
export const ThemeMenuOpenWithInstalledThemes: Story = {
  parameters: {
    primedAlertSettings: {},
    primedInstalledThemes: Array.from({ length: 10 }, (_, index): DormouseTheme => ({
      id: `storybook.installed-${index}`,
      label: `Installed Theme ${index}`,
      type: 'dark',
      swatch: '#2f3b47',
      accent: '#7fb4d8',
      vars: {},
      origin: {
        kind: 'installed',
        extensionId: `storybook/theme-${index}`,
        installedAt: '2026-01-01T00:00:00.000Z',
      },
    })),
  },
  play: openPickerMenu(/^Theme:/),
};

/**
 * VS Code owns the theme; without a shell choice, General is omitted and
 * Notifications becomes the first topic.
 */
export const HostOwnsTheme: Story = {
  parameters: {
    hostOwnsTheme: true,
    primedAlertSettings: {},
  },
};

/** The shells a standalone host detects, seeded into the shell store the way
 *  `main.tsx` does at boot. */
const DEFAULT_SHELLS = [
  { name: 'zsh', path: '/bin/zsh' },
  { name: 'bash', path: '/bin/bash' },
  { name: 'fish', path: '/opt/homebrew/bin/fish' },
];

/**
 * Standalone with several shells detected: the Shell row joins the Theme row,
 * grouped with it rather than divided from it. Below two shells there is
 * nothing to switch between and the row is absent, which is why every other
 * story here has no Shell row.
 */
export const ShellRow: Story = {
  parameters: {
    primedShells: DEFAULT_SHELLS,
    primedAlertSettings: {},
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    const theme = body.getByRole('button', { name: /^Theme:/ });
    const shell = body.getByRole('button', { name: /^Shell:/ });
    await expect(shell.getBoundingClientRect().height).toBe(theme.getBoundingClientRect().height);
    await expect(shell.style.boxShadow).toBe(theme.style.boxShadow);
    await expect(shell.querySelector('[data-theme-swatch]')).toBeNull();
  },
};

export const ShellRowDark: Story = {
  ...ShellRow,
  globals: { theme: 'Dark (Visual Studio)' },
};

/**
 * The shell dropdown open, with the selected row's check. Positioned `fixed`
 * off the trigger rect for the same reason the theme menu is.
 */
export const ShellMenuOpen: Story = {
  parameters: {
    primedShells: [
      { name: 'PowerShell 7', path: 'pwsh.exe' },
      { name: 'Developer Command Prompt for VS 2022', path: 'cmd.exe', args: ['/k', 'VsDevCmd.bat'] },
    ],
    primedAlertSettings: {},
  },
  play: async (context) => {
    await openPickerMenu(/^Shell:/)(context);
    const menu = dialog(context.canvasElement).getByRole('menu', { name: 'Shell' });
    const label = within(menu).getByText('Developer Command Prompt for VS 2022');
    await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    await expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(context.canvasElement.ownerDocument.documentElement.clientWidth);
  },
};

/** The terminal font menu: every font numbered while among the first nine, and
 *  Other… on 0 however many fonts there are. */
export const FontMenuOpen: Story = {
  parameters: {
    primedAlertSettings: {},
  },
  play: openPickerMenu(/^Terminal font:/),
};

/**
 * The VS Code host again: its native `dormouse.selectShell` QuickPick owns the
 * shell, so the row is absent despite shells being seeded (`hostOwnsShells`).
 */
export const HostOwnsShells: Story = {
  parameters: {
    hostOwnsShells: true,
    primedShells: DEFAULT_SHELLS,
    primedAlertSettings: {},
  },
};

/**
 * The Remote control topic sits below the push settings whose `no-burrow` copy
 * points at it, holding its choices while networking is on. Stories without `primedBurrow` represent a build with no Burrow
 * service behind the webview: the topic renders nothing at all rather than
 * offering a choice the build cannot honor (`docs/specs/remote-network.md` ->
 * "Settings → Network"). `NetworkSettings.stories` and
 * `RemoteControlSection.stories` cover their own states.
 */
export const WithRemoteControl: Story = {
  parameters: {
    primedBurrow: { status: enrolledStatus({ pairedClients: 1 }) },
    primedAlertSettings: { pushEnabled: true },
  },
  play: async ({ canvasElement }) => {
    await selectTopic('Remote control')({ canvasElement });
    const body = dialog(canvasElement);
    await body.findByText('Paired phones');
    await expect(body.getByRole('switch', { name: 'Enable networking on' })).toBeInTheDocument();
  },
};

export const RemoteControlSetup: Story = {
  ...PushNotEnrolled,
  play: selectTopic('Remote control'),
};

export const SearchRemoteControl: Story = {
  ...WithRemoteControl,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    fireEvent.change(body.getByRole('searchbox'), { target: { value: 'relay' } });
    await expect(body.getByRole('region', { name: 'Remote control' })).toHaveTextContent('Persistent Relay');
    await expect(contentsButton(body, 'Remote control')).toBeVisible();
    // Updates live in About: a search for them leaves Remote control out.
    fireEvent.change(body.getByRole('searchbox'), { target: { value: 'never updates itself' } });
    await waitFor(() => expect(body.getByText(/It never updates itself/)).toBeVisible());
    await expect(body.getByText('Paired phones')).not.toBeVisible();
  },
};

/**
 * Networking off: push and managed voice say they are off, and why,
 * each pointing at the Network topic, which the link scrolls to.
 */
export const NotificationsUnderNothing: Story = {
  parameters: {
    primedBurrow: {
      status: UNENROLLED_STATUS,
      network: networkPolicyResult(nothingPolicy(), 'hosted', []),
    },
    primedManagedVoice: { configured: true },
    primedAlertSettings: { pushEnabled: true, speakEnabled: true },
  },
  play: async ({ canvasElement }) => {
    await selectTopic('Notifications')({ canvasElement });
    const body = dialog(canvasElement);
    await body.findByText(/Push is off while/);
    await body.findByText(/Natural Voice is off while/);
    const [link] = within(body.getByRole('region', { name: 'Notifications' })).getAllByRole('button', { name: 'Network' });
    await userEvent.click(link!);
    await waitForTopicScroll(body.getByRole('region', { name: 'Network' }));
  },
};

export const Notifications: Story = {
  ...PushManyDevices,
  play: async ({ canvasElement }) => {
    await selectTopic('Notifications')({ canvasElement });
    const body = dialog(canvasElement);
    await expect(body.queryByText(/This workspace:/)).not.toBeInTheDocument();
    await expect(body.queryByRole('radiogroup', { name: /for this workspace/ })).not.toBeInTheDocument();
  },
};

export const Light: Story = {
  ...WithRules,
  globals: { theme: 'Light (Visual Studio)' },
};

export const Dark: Story = {
  ...WithRules,
  globals: { theme: 'Dark (Visual Studio)' },
};

/** The same query finds settings in different topics, with their original copy. */
export const SearchAcrossTopics: Story = {
  ...WithRules,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    fireEvent.change(body.getByRole('searchbox'), { target: { value: 'push' } });
    await expect(body.getByRole('region', { name: 'Notifications' })).toBeVisible();
    await expect(body.queryByRole('button', { name: /^Theme:/ })).not.toBeInTheDocument();
  },
};

export const SearchDescription: Story = {
  ...Default,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    fireEvent.change(body.getByRole('searchbox'), { target: { value: 'count as away' } });
    await expect(body.getByRole('textbox', { name: /Away after:/ })).toBeVisible();
  },
};

export const SearchNoResults: Story = {
  ...Default,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    fireEvent.change(body.getByRole('searchbox'), { target: { value: 'unfindable' } });
    await expect(body.getByRole('status')).toHaveTextContent('No settings found.');
  },
};

export const ClickOutsideToClose: Story = {
  ...Default,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    const backdrop = body.getByRole('dialog').parentElement!;
    await userEvent.pointer([
      { keys: '[MouseLeft>]', target: body.getByRole('searchbox') },
      { keys: '[/MouseLeft]', target: backdrop },
    ]);
    await expect(body.getByRole('dialog')).toBeInTheDocument();
    await userEvent.click(backdrop);
    await expect(body.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(body.getByRole('button', { name: 'Open settings' }));
    await expect(body.getByRole('searchbox')).toHaveFocus();
  },
};

export const Narrow: Story = {
  ...WithRules,
  globals: { viewport: { value: 'mobile2', isRotated: false } },
};

export const ShortViewport: Story = {
  ...PushManyDevices,
  render: () => <>
    <style>{`body { ${OVERLAY_MAX_HEIGHT_VAR.modal}: 20rem; }`}</style>
    <DialogStory />
  </>,
};

export const ScrollFades: Story = {
  ...Default,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    const content = body.getByRole('region', { name: 'General' }).parentElement!;
    const edges = () => [...content.parentElement!.querySelectorAll<HTMLElement>('[data-scroll-fade]')]
      .map((fade) => fade.dataset.scrollFade);
    await waitFor(() => expect(edges()).toEqual(['below']));
    content.scrollTo({ top: content.scrollHeight, behavior: 'instant' });
    await waitFor(() => expect(edges()).toEqual(['above']));
    content.scrollTo({ top: (content.scrollHeight - content.clientHeight) / 2, behavior: 'instant' });
    await waitFor(() => expect(edges()).toEqual(['above', 'below']));
    fireEvent.change(body.getByRole('searchbox'), { target: { value: 'count as away' } });
    await waitFor(() => expect(edges()).toEqual([]));
    fireEvent.change(body.getByRole('searchbox'), { target: { value: '' } });
    await waitFor(() => expect(edges()).toEqual(['below']));
  },
};

export const ScrollFollowsContents: Story = {
  ...WithRules,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    await clickTopic(body, 'General');
    const section = body.getByRole('region', { name: 'Notifications' });
    const content = section.parentElement!;
    // Manual input cancels any remaining topic-animation frame. A bare
    // scrollTo can race that frame and have its smooth scroll stopped in WebKit.
    fireEvent.wheel(content, { deltaY: content.scrollHeight });
    content.scrollTo({ top: content.scrollHeight, behavior: 'smooth' });
    await waitFor(() => {
      expect(Math.abs(content.scrollHeight - content.clientHeight - content.scrollTop)).toBeLessThan(2);
      expect(contentsButton(body, 'About')).toHaveAttribute('aria-current', 'location');
    });
  },
};

export const HoverSettingsOverridesScroll: Story = {
  ...WithRules,
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    const heading = body.getByRole('heading', { name: 'Notifications' });
    const content = body.getByRole('region', { name: 'Notifications' }).parentElement!;
    const scrollTop = content.scrollTop;
    await expect(contentsButton(body, 'General')).toHaveAttribute('aria-current', 'location');
    await userEvent.hover(heading);
    await expect(contentsButton(body, 'Notifications')).toHaveAttribute('aria-current', 'location');
    await expect(content.scrollTop).toBe(scrollTop);
    await userEvent.unhover(heading);
    await expect(contentsButton(body, 'General')).toHaveAttribute('aria-current', 'location');
    await userEvent.hover(heading);
  },
};

const OFFICIAL_STAMP: BuildStamp = { version: '1.2.0', commit: '4c1e09ab', commitsSinceVersion: 0, dirty: false, official: true, host: 'standalone' };
const DEVELOPMENT_STAMP: BuildStamp = { version: '1.2.0', commit: 'd080b4f5', commitsSinceVersion: 14, dirty: false, official: false, host: 'standalone' };

/** About's stories: Standalone with an unenrolled Hosted Burrow, unless a story says otherwise. */
function aboutParameters(buildStamp: BuildStamp | undefined, status: BurrowConsoleStatus | null = UNENROLLED_STATUS) {
  return { buildStamp, ...(status ? { primedBurrow: { status } } : {}) };
}

/** Opens About, the last topic, and checks the install kind it names. */
function aboutShows(kind: RegExp) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    await selectTopic('About')({ canvasElement });
    const about = dialog(canvasElement).getByRole('region', { name: 'About' });
    await waitFor(() => expect(about).toHaveTextContent(kind));
  };
}

/**
 * Settings → About (`docs/specs/deploy.md` → "Build stamp") for what CI's
 * release workflow shipped: source links point at the tag.
 */
export const AboutOfficial: Story = {
  parameters: aboutParameters(OFFICIAL_STAMP),
  play: aboutShows(/Official release/),
};

export const AboutOfficialVsCode: Story = {
  parameters: aboutParameters({ ...OFFICIAL_STAMP, host: 'vscode' }),
  play: aboutShows(/Official release · 4c1e09ab · VS Code extension/),
};

/** A local build — `pnpm dogfood:standalone`, `dev:standalone` — carries the commits past its tag. */
export const AboutDevelopment: Story = {
  parameters: aboutParameters(DEVELOPMENT_STAMP),
  // The update controls sit between the version and the build line.
  play: aboutShows(/Dormouse version 1\.2\.0\+14\D.*Development build/),
};

export const AboutDevelopmentDirty: Story = {
  parameters: aboutParameters({ ...DEVELOPMENT_STAMP, dirty: true }),
  play: aboutShows(/with uncommitted changes/),
};

/** A shallow clone, where the version tag was not there to count from. */
export const AboutDevelopmentUnknownCount: Story = {
  parameters: aboutParameters({ ...DEVELOPMENT_STAMP, commitsSinceVersion: null }),
  play: aboutShows(/Dormouse version 1\.2\.0\+\?/),
};

/** Self-host outranks official or not: it names the one Relay this build reaches. */
export const AboutSelfHost: Story = {
  parameters: aboutParameters(DEVELOPMENT_STAMP, SELF_HOST_UNENROLLED_STATUS),
  play: aboutShows(/Self-host build/),
};

/** A bundle built without the stamp — Storybook's own. */
export const AboutUnstamped: Story = {
  parameters: aboutParameters(undefined),
  play: aboutShows(/Dormouse, version unknown/),
};

/** The website's desktop playground: no Burrow, so no Network topic, and a download link. */
export const AboutPlayground: Story = {
  parameters: aboutParameters({ ...DEVELOPMENT_STAMP, host: 'playground' }, null),
  play: async ({ canvasElement }) => {
    await aboutShows(/Web playground/)({ canvasElement });
    await expect(dialog(canvasElement).getByRole('button', { name: 'Download Dormouse' })).toBeVisible();
  },
};

/**
 * Command mode set to the user's own keys: Use the default offered, and
 * neither picker offering the key the other holds.
 */
export const CommandModeCustom: Story = {
  parameters: {
    primedAlertSettings: {},
  },
  beforeEach: () => {
    setCommandModeGestureSetting({ useDefault: false, custom: { first: 'ControlLeft', second: 'ControlRight' } });
    return _resetCommandModeGestureForTesting;
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    const useDefault = body.getByRole('button', { name: /^Use the default/ });
    await expect(useDefault).toBeVisible();
    const first = body.getByRole('button', { name: /^First key:/ });
    // At the end of the hint under the keys.
    await expect(body.getByText(/^Leaves the terminal for command mode/)).toContainElement(useDefault);
    await expect(first).toHaveAccessibleName('First key: Left Ctrl');
    await userEvent.click(first);
    // The other key's row stays, numbered and disabled.
    await expect(await body.findByRole('menuitemradio', { name: /^Right Ctrl/ })).toHaveAttribute('aria-disabled', 'true');
  },
};

/** The gesture test after one good try and one with the second key too late. */
export const CommandModeTest: Story = {
  parameters: {
    primedAlertSettings: {},
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    await userEvent.click(body.getByRole('button', { name: 'Click here to test' }));
    const test = await body.findByRole('dialog', { name: 'Test command mode' });
    const { first, second } = getLeaderGesture();
    const tap = (code: string) => fireEvent.keyDown(document.activeElement!, { key: code.replace(/Left|Right/, ''), code });
    tap(first);
    tap(second);
    tap(first);
    // A Selfie render freezes the clock, so the late tap moves it on itself.
    const now = Date.now;
    Date.now = () => now() + 600;
    try {
      tap(second);
    } finally {
      Date.now = now;
    }
    await waitFor(() => expect(within(test).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['2Faster', '1Good']));
  },
};

const DAY = 86_400_000;

/** About with update checks on: Check for updates now and the switch beside the version. */
export const AboutUpdates: Story = {
  args: { initialTopic: 'about' },
  parameters: {
    primedAlertSettings: {},
    primedBurrow: {
      status: UNENROLLED_STATUS,
      network: networkPolicyResult({ level: 'local', allowed: [], autoUpdate: true }, 'hosted', []),
    },
    primedUpdates: { checkedAt: Date.now() },
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    await body.findByRole('button', { name: 'Check for updates now' });
    await expect(body.getByRole('switch', { name: 'Check automatically on' })).toBeVisible();
    await body.findByText(/^Last checked today\./);
  },
};

/** Networking off and nine days since the last check: the switch greyed, and Check for updates now still works. */
export const AboutCheckDue: Story = {
  args: { initialTopic: 'about' },
  parameters: {
    primedAlertSettings: {},
    primedBurrow: { status: UNENROLLED_STATUS, network: networkPolicyResult(nothingPolicy(), 'hosted', []) },
    primedUpdates: { checkedAt: Date.now() - 9 * DAY },
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    await body.findByText(/Last checked 9 days ago\./);
    // Greyed in place, as Network's restriction is.
    await expect(body.getByRole('switch', { name: /^Check automatically/ })).toBeDisabled();
    await userEvent.click(body.getByRole('button', { name: 'Check for updates now' }));
    await body.findByText(/Last checked today\./);
  },
};

/** VS Code: the Marketplace, not Dormouse, updates the extension, so About offers no checks. */
export const AboutVsCode: Story = {
  args: { initialTopic: 'about' },
  parameters: {
    primedAlertSettings: {},
    primedBurrow: {
      status: UNENROLLED_STATUS,
      network: networkPolicyResult({ level: 'local', allowed: [], autoUpdate: false }, 'hosted', []),
    },
    hostOwnsUpdates: true,
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    await body.findByText(/installs Dormouse updates from the Marketplace/);
    await expect(body.queryByRole('switch', { name: /^Check automatically/ })).toBeNull();
  },
};

const skillAgent = (id: AgentSkillStatus['id'], label: string, state: AgentSkillStatus['state'], home: string, instructions: string): AgentSkillStatus => ({
  id, label, state, skillFile: `~/${home}/skills/dormouse/SKILL.md`, instructionsFile: `~/${instructions}`,
});

/** Agent skills with one agent on an older install, one current, and one without: Update, Remove, and Install. */
export const AgentSkills: Story = {
  args: { initialTopic: 'skills' },
  parameters: {
    primedAlertSettings: {},
    primedAgentSkills: [
      skillAgent('claude', 'Claude Code', 'outdated', '.claude', '.claude/CLAUDE.md'),
      skillAgent('codex', 'Codex', 'installed', '.agents', '.codex/AGENTS.md'),
      skillAgent('gemini', 'Gemini and Antigravity', 'missing', '.agents', '.gemini/GEMINI.md'),
    ],
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    await body.findByRole('button', { name: 'Update the Dormouse skill for Claude Code' });
    await expect(body.getByRole('button', { name: 'Remove the Dormouse skill for Codex' })).toBeVisible();
    await expect(body.getByRole('button', { name: 'Install the Dormouse skill for Gemini and Antigravity' })).toBeVisible();
  },
};

/** A fresh computer with only Claude Code: Install for it, and the others not found. */
export const AgentSkillsFresh: Story = {
  args: { initialTopic: 'skills' },
  parameters: {
    primedAlertSettings: {},
    primedAgentSkills: [
      skillAgent('claude', 'Claude Code', 'missing', '.claude', '.claude/CLAUDE.md'),
      skillAgent('codex', 'Codex', 'not-found', '.agents', '.codex/AGENTS.md'),
      skillAgent('gemini', 'Gemini and Antigravity', 'not-found', '.agents', '.gemini/GEMINI.md'),
    ],
  },
  play: async ({ canvasElement }) => {
    const body = dialog(canvasElement);
    await body.findByRole('button', { name: 'Install the Dormouse skill for Claude Code' });
    await expect(body.getAllByText(/Not found on this computer/)).toHaveLength(2);
  },
};
