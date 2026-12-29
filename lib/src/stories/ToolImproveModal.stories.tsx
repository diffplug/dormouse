import { useLayoutEffect } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { ToolImproveModal } from '../components/wall/ToolImproveModal';
import { toolImproveFacts } from '../components/wall/tool-improve-prompt';

// The modal a Tool's "improve tool" opens. Each fixture holds the identity params
// a `dor` launch writes that `toolImproveFacts` reads.

const SURFACE = 'surface:12';
const tool = (params: Record<string, unknown>): Record<string, unknown> => ({ surfaceType: 'tool', toolLaunch: { cwd: '/Users/me/projects/dormouse' }, ...params });
const REVIEW_DIR = '/Users/me/projects/dormouse.dor-tool-improve/.claude/worktrees/tool-improve-prompt';
const REVIEW_TARGET = `${REVIEW_DIR}/lib/src/stories/__fixtures__/terminal-context/scrollback-with-wide-glyphs-and-osc-8-links.json`;
const REVIEW_ARGV = ['node', `${REVIEW_DIR}/tools/fixture-review/server.mjs`, '--theme', 'system', '--layout', 'side-by-side', '--watch', REVIEW_TARGET];

const FIXTURES = {
  project: tool({ command: 'pnpm storybook', toolName: 'storybook', toolOrigin: { file: '/Users/me/projects/dormouse/dormouse.yml' } }),
  imported: tool({
    command: 'pnpm --dir /Users/me/.config/dormouse/supertools dashboard --repo diffplug/dormouse',
    toolArgv: ['pnpm', '--dir', '/Users/me/.config/dormouse/supertools', 'dashboard', '--repo', 'diffplug/dormouse'], toolName: 'prs', toolScope: 'user',
    toolLaunch: { cwd: '/Users/me/projects/dormouse', args: ['--repo', 'diffplug/dormouse'] },
    toolOrigin: { file: '/Users/me/.config/dormouse/supertools/dormouse.yml', entry: 'pr-dashboard', importedBy: '/Users/me/.config/dormouse/dormouse.yml' },
  }),
  anonymous: tool({ command: 'python3 -m http.server 0', toolArgv: ['python3', '-m', 'http.server', '0'] }),
  builtin: tool({
    command: 'dor __view-markdown /Users/me/projects/dormouse/README.md', toolArgv: ['dor', '__view-markdown', '/Users/me/projects/dormouse/README.md'], toolName: 'markdown', toolScope: 'builtin',
    toolTarget: '/Users/me/projects/dormouse/README.md',
  }),
  onFile: tool({
    command: REVIEW_ARGV.join(' '), toolArgv: REVIEW_ARGV, toolLaunch: { cwd: `${REVIEW_DIR}/lib`, args: [REVIEW_TARGET] }, toolName: 'fixture-review', toolTarget: REVIEW_TARGET,
    toolOrigin: { file: `${REVIEW_DIR}/dormouse.yml` },
  }),
};
type Fixture = keyof typeof FIXTURES;

/** Never the real clipboard or a real pane: the owner clicks through these as actions. */
function Improve({ fixture, width, onCopy, onOpenTerminal, onOpenPage, onClose }: {
  fixture: Fixture;
  /** A window this narrow, which the modal's fixed overlay fills. */
  width?: number;
  onCopy(text: string): void; onOpenTerminal(directory: string): void; onOpenPage(url: string): void; onClose(): void;
}) {
  useLayoutEffect(() => {
    if (!width) return;
    const { style } = document.body;
    // A transformed body holds the overlay's fixed box to its own width.
    Object.assign(style, { width: `${width}px`, minHeight: '100vh', transform: 'translateZ(0)' });
    return () => { Object.assign(style, { width: '', minHeight: '', transform: '' }); };
  }, [width]);
  return <main className="min-h-screen bg-app-bg">
    <ToolImproveModal facts={toolImproveFacts(SURFACE, FIXTURES[fixture])!} home="/Users/me" onCopy={onCopy} onOpenTerminal={onOpenTerminal} onOpenPage={onOpenPage} onClose={onClose} />
  </main>;
}

const meta = {
  title: 'Modals/ToolImproveModal',
  component: Improve,
  args: { fixture: 'project', onCopy: fn(), onOpenTerminal: fn(), onOpenPage: fn(), onClose: fn() },
  // Every fixture differs only in its details, so each story shows them.
  play: async () => {
    const dialog = await expectOpenedCollapsed();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Show details' }));
    // Only the placeholders hide now.
    for (const shut of dialog.querySelectorAll('[data-collapse="shut"]')) await expect(shut).toHaveTextContent('included here>');
    // Let the tween finish before the layout checks and the snapshot.
    await Promise.all(dialog.getAnimations({ subtree: true }).map(animation => animation.finished));
    expectNoSpill(dialog);
  },
} satisfies Meta<typeof Improve>;
export default meta;
type Story = StoryObj<typeof meta>;

const getDialog = () => within(document.body).getByRole('dialog', { name: 'Improve this Tool' });
/** The prompt's text in its open or its shut collapses. */
const promptIn = (dialog: HTMLElement, state: 'open' | 'shut') => [...within(dialog).getByLabelText('Prompt to copy').querySelectorAll(`[data-collapse="${state}"]`)]
  .map(element => element.textContent).join('\n');

/** Opens with the prompt's button focused and the facts hidden, in the rows and in the prompt. */
async function expectOpenedCollapsed() {
  const dialog = getDialog();
  await expect(within(dialog).getByRole('radio', { checked: true })).toBeInTheDocument();
  // The frame focuses it in an effect, which a built Storybook runs outside `act`, so after this line.
  await waitFor(() => expect(within(dialog).getByRole('button', { name: /Copy prompt/ })).toHaveFocus());
  const toggle = within(dialog).getByRole('button', { name: 'Show details' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toHaveAttribute('aria-hidden', 'true');
  await expect(promptIn(dialog, 'shut')).toContain('It was started in');
  // The first paragraph ends in the placeholder for the hidden lines.
  await expect(promptIn(dialog, 'open')).toContain('reading the output. <full details included here>');
  return dialog;
}

function expectNoSpill(dialog: HTMLElement) {
  const box = dialog.getBoundingClientRect();
  // Nothing spills sideways: every control inside the dialog, every row within its own width.
  for (const button of dialog.querySelectorAll('button')) {
    const rect = button.getBoundingClientRect();
    const label = button.getAttribute('aria-label') ?? button.textContent ?? '';
    expect(rect.left, label).toBeGreaterThanOrEqual(box.left);
    expect(rect.right, label).toBeLessThanOrEqual(box.right);
  }
  for (const element of [dialog, ...dialog.querySelectorAll<HTMLElement>('dl, dd')]) {
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
  }
}

export const ProjectTool: Story = {};
/** As it opens: the facts hidden behind Show details. */
export const DetailsHidden: Story = { args: { fixture: 'onFile' }, play: async () => expectNoSpill(await expectOpenedCollapsed()) };
/** Imported as `prs` from the `pr-dashboard` entry in a clone beside the user file. */
export const ImportedToolRenamed: Story = { args: { fixture: 'imported' } };
export const AnonymousTool: Story = { args: { fixture: 'anonymous' } };
export const BuiltinTool: Story = { args: { fixture: 'builtin' } };
/** A `$TARGET` Tool with a long argument list and a long path. */
export const OpenedOnFile: Story = { args: { fixture: 'onFile' } };
/** A narrow window, such as a VS Code side panel. */
export const NarrowWindow: Story = { args: { fixture: 'onFile', width: 320 } };
/** The other approach: the prompt gains the command that starts a second copy. */
export const ReproduceElsewhere: Story = {
  args: { fixture: 'onFile' },
  play: async () => {
    const dialog = getDialog();
    await userEvent.click(within(dialog).getByRole('radio', { checked: false }));
    // The steps are the second thing hidden with the details.
    await expect(promptIn(dialog, 'shut')).toContain('1. Start the copy with `dor tool --fresh');
    await expect(promptIn(dialog, 'open')).toContain('as it is: <full details to reproduce in a new surface>');
  },
};
