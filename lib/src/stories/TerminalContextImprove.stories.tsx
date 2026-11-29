import { useLayoutEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, within } from 'storybook/test';
import { FrameCornersIcon, XIcon } from '@phosphor-icons/react';
import { MODAL_OVERLAY_INSET, ModalCloseButton, ModalFrame, OVERLAY_MAX_HEIGHT, PANE_HEADER_HEIGHT_PX } from '../components/design';
import { placeTerminalContext, type ContextSide } from '../components/wall/terminal-context-placement';
import { TerminalContextView } from '../components/wall/TerminalContextView';
import { contextHostStyle } from '../components/wall/TerminalContextOverlay';
import type { ContextMode } from '../components/wall/wall-context';
import { ToolImprovePanel } from '../components/wall/ToolImprovePanel';
import { toolImproveFacts, type ToolImproveApproach } from '../components/wall/tool-improve-prompt';

// Prototype of the "improve this Tool" panel: the Terminal Context's improve detail,
// and the same content in a modal. Each fixture is a Tool Surface's params as the
// Wall writes them at launch; the panel reads them through `toolImproveFacts`.

const SURFACE = 'surface:12';
const tool = (params: Record<string, unknown>): Record<string, unknown> => ({ surfaceType: 'tool', toolRender: 'agent-browser-screencast', toolPort: 'auto', cwd: '/Users/me/projects/dormouse', toolCwd: '/Users/me/projects/dormouse', ...params });
const REVIEW_DIR = '/Users/me/projects/dormouse.dor-tool-improve/.claude/worktrees/tool-improve-prompt';
const REVIEW_TARGET = `${REVIEW_DIR}/lib/src/stories/__fixtures__/terminal-context/scrollback-with-wide-glyphs-and-osc-8-links.json`;
const REVIEW_ARGV = ['node', `${REVIEW_DIR}/tools/fixture-review/server.mjs`, '--theme', 'system', '--layout', 'side-by-side', '--watch', REVIEW_TARGET];

const FIXTURES = {
  project: tool({ command: 'pnpm storybook', toolName: 'storybook', toolKey: ['storybook', 'storybook', '/Users/me/projects/dormouse'], toolOrigin: { file: '/Users/me/projects/dormouse/dormouse.yml' } }),
  user: tool({
    command: 'node /Users/me/.config/dormouse/notes/serve.mjs', toolArgv: ['node', '/Users/me/.config/dormouse/notes/serve.mjs'], toolName: 'notes', toolScope: 'user', toolCwd: '/Users/me/notes',
    toolOrigin: { file: '/Users/me/.config/dormouse/dormouse.yml' },
  }),
  imported: tool({
    command: 'pnpm --dir /Users/me/.config/dormouse/supertools dashboard --repo diffplug/dormouse',
    toolArgv: ['pnpm', '--dir', '/Users/me/.config/dormouse/supertools', 'dashboard', '--repo', 'diffplug/dormouse'], toolInputs: ['--repo', 'diffplug/dormouse'], toolName: 'prs', toolScope: 'user',
    toolOrigin: { file: '/Users/me/.config/dormouse/supertools/dormouse.yml', entry: 'pr-dashboard', importedBy: '/Users/me/.config/dormouse/dormouse.yml' },
  }),
  anonymous: tool({ command: 'python3 -m http.server 0', toolArgv: ['python3', '-m', 'http.server', '0'], toolRender: 'iframe' }),
  builtin: tool({
    command: 'dor __view-file /Users/me/projects/dormouse/README.md', toolArgv: ['dor', '__view-file', '/Users/me/projects/dormouse/README.md'], toolName: 'file', toolScope: 'builtin',
    toolRender: 'iframe', toolPort: 'announced', toolTarget: '/Users/me/projects/dormouse/README.md',
  }),
  onFile: tool({
    command: REVIEW_ARGV.join(' '), toolArgv: REVIEW_ARGV, toolInputs: [REVIEW_TARGET], toolCwd: `${REVIEW_DIR}/lib`, toolName: 'fixture-review', toolTarget: REVIEW_TARGET,
    toolOrigin: { file: `${REVIEW_DIR}/dormouse.yml` },
  }),
};
type Fixture = keyof typeof FIXTURES;

/** Never the real clipboard or a real pane: the owner clicks through these as actions. */
type Callbacks = { onCopy(text: string): void; onOpenTerminal(directory: string): void };

function panel(fixture: Fixture, approach: ToolImproveApproach | undefined, callbacks: Callbacks) {
  const facts = toolImproveFacts(SURFACE, FIXTURES[fixture], { launch: true })!;
  return <ToolImprovePanel facts={facts} initialApproach={approach} home="/Users/me" onCopy={callbacks.onCopy} onOpenTerminal={callbacks.onOpenTerminal} />;
}

/** The context over a Tool pane, the improve detail open. */
function ImproveInContext({ fixture, approach, paneWidth: widest = 900, paneHeight = 900, ...callbacks }: Callbacks & { fixture: Fixture; approach?: ToolImproveApproach; paneWidth?: number; paneHeight?: number }) {
  // No wider than the canvas less the page's `p-5`, so a narrow Storybook pane never scrolls the story sideways.
  const [paneWidth, setPaneWidth] = useState(widest);
  useLayoutEffect(() => {
    const fit = () => setPaneWidth(Math.min(widest, window.innerWidth - 40));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [widest]);
  const [side, setSide] = useState<ContextSide | undefined>();
  const [mode, setMode] = useState<ContextMode>('properties');
  const bounds = { x: 0, y: 0, width: paneWidth, height: paneHeight };
  const placement = placeTerminalContext(bounds, bounds, false, side);
  const title = fixture === 'anonymous' ? 'python3 -m http.server 0' : fixture === 'builtin' ? 'README.md' : String(FIXTURES[fixture].toolName);
  return <main className="min-h-screen bg-app-bg p-5 font-mono text-sm text-foreground">
    <div className="relative overflow-hidden rounded-lg bg-terminal-bg text-terminal-fg" style={{ width: paneWidth, height: paneHeight }}>
      <div className="flex items-center gap-2 bg-header-active-bg px-2.5 text-header-active-fg" style={{ height: PANE_HEADER_HEIGHT_PX }}><span className="truncate">{title}</span><span className="ml-auto flex items-center gap-3"><FrameCornersIcon size={13} /><XIcon size={13} /></span></div>
      <pre className="m-0 p-3 leading-6 text-muted">{`~/projects/dormouse ❯ ${String(FIXTURES[fixture].command)}`}</pre>
      <div className="absolute flex flex-col" style={contextHostStyle(placement, mode)}>
        <TerminalContextView mode={mode} onModeChange={setMode} placement={{ ...placement, onChange: setSide }} surfaceId={SURFACE} cwd="~/projects/dormouse"
          terminalRole="tool" runningCommand={String(FIXTURES[fixture].command)} onCopyImprovePrompt={() => {}} initialDetail="improve" improvePanel={panel(fixture, approach, callbacks)}
          titleSources={[{ source: 'Command', value: title, note: 'Used' }]} scan={{ status: 'loaded', entries: [] }} todo={false}
          explorerLabel="Reveal in Finder" canExplore browserProviders={['agent-browser']} canIframe
          onClose={() => {}} onCopyId={() => {}} onCopyPath={() => {}} onExplore={() => {}} onPort={() => {}} onTodo={() => {}} onReset={() => {}} onPromote={() => {}}>
          <div />
        </TerminalContextView>
      </div>
    </div>
  </main>;
}

const meta = {
  title: 'Prototypes/Improve this Tool',
  component: ImproveInContext,
  parameters: { layout: 'fullscreen' },
  args: { fixture: 'project', onCopy: fn(), onOpenTerminal: fn() },
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement).getByRole('dialog', { name: 'Improve this Tool' });
    await expect(within(dialog).getByRole('radio', { checked: true })).toBeInTheDocument();
    const box = dialog.getBoundingClientRect();
    // Nothing spills sideways: every control inside the dialog, every row within its own width.
    for (const button of dialog.querySelectorAll('button')) {
      const rect = button.getBoundingClientRect();
      expect(rect.left, button.getAttribute('aria-label') ?? button.textContent ?? '').toBeGreaterThanOrEqual(box.left);
      expect(rect.right, button.getAttribute('aria-label') ?? button.textContent ?? '').toBeLessThanOrEqual(box.right);
    }
    for (const element of [dialog, ...dialog.querySelectorAll<HTMLElement>('[data-tool-improve] dl, [data-tool-improve] dd')]) {
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
    }
  },
} satisfies Meta<typeof ImproveInContext>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ProjectTool: Story = {};
export const UserTool: Story = { args: { fixture: 'user' } };
/** Imported as `prs` from the `pr-dashboard` entry in a clone beside the user file. */
export const ImportedToolRenamed: Story = { args: { fixture: 'imported' } };
export const AnonymousTool: Story = { args: { fixture: 'anonymous' } };
export const BuiltinTool: Story = { args: { fixture: 'builtin' } };
/** A `$TARGET` Tool with a long argument list and a long path. */
export const OpenedOnFile: Story = { args: { fixture: 'onFile' } };
export const ReproduceFirst: Story = { args: { fixture: 'onFile', approach: 'reproduce' } };
/** The context's minimum width. */
export const MinimumWidth: Story = { args: { fixture: 'onFile', paneWidth: 280, paneHeight: 720 } };

/** The same content in the app's ordinary modal shell, to compare with the context's detail. */
export const InModal: Story = {
  args: { fixture: 'onFile' },
  render: ({ fixture, approach, onCopy, onOpenTerminal }) => <main className="min-h-screen bg-app-bg">
    <ModalFrame titleId="improve-tool-title" elevation="modal" overlayClassName={MODAL_OVERLAY_INSET}
      className={`${OVERLAY_MAX_HEIGHT.modal} flex w-full max-w-[36rem] flex-col overflow-y-auto text-sm`} onEscape={() => {}}>
      <div className="mb-2 flex shrink-0 items-start gap-3">
        <h2 id="improve-tool-title" className="min-w-0 flex-1 text-sm font-semibold leading-5">Improve this Tool</h2>
        <ModalCloseButton />
      </div>
      {panel(fixture, approach, { onCopy, onOpenTerminal })}
    </ModalFrame>
  </main>,
  play: async () => {
    const dialog = within(document.body).getByRole('dialog', { name: 'Improve this Tool' });
    await expect(within(dialog).getByRole('button', { name: /Copy prompt/ })).toBeVisible();
  },
};
