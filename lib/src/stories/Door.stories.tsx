import type { Meta, StoryObj } from '@storybook/react';
import { Door } from '../components/Door';

function DoorStory({
  width = 260,
  reducedMotion = false,
  ...props
}: React.ComponentProps<typeof Door> & {
  width?: number;
  reducedMotion?: boolean;
}) {
  return (
    <div
      className={reducedMotion ? '[&_button]:!animate-none [&_*]:!transition-none' : undefined}
      style={{ width }}
    >
      <div className="bg-app-bg flex h-16 items-end border-t border-border px-4">
        <Door {...props} />
      </div>
    </div>
  );
}

const meta: Meta<typeof DoorStory> = {
  title: 'Components/Door',
  component: DoorStory,
  args: {
    title: 'build-server',
    status: 'IDLE',
    // Stories draw the static treatment; the arrival burst is frozen out by
    // `cfg.alert.ringingPaused` in a Selfie render anyway.
    episode: null,
    todo: false,
    width: 260,
    reducedMotion: false,
  },
  argTypes: {
    title: { control: 'text' },
    // Only the latched ring reaches the Door; every other status draws the same
    // plain pill (`docs/specs/alert.md` -> Door).
    status: { control: 'radio', options: ['IDLE', 'ALERT_RINGING'] },
    todo: { control: 'boolean' },
    speechState: { control: 'radio', options: [undefined, 'speaking', 'spoken'] },
    phase: { control: 'radio', options: [null, 'working', 'blocked'] },
    blockedKind: { control: 'radio', options: [null, 'permission', 'question', 'auth'] },
    width: { control: 'number' },
    reducedMotion: { control: 'boolean' },
  },
};

export default meta;
type Story = StoryObj<typeof DoorStory>;

export const Default: Story = {};
export const Ringing: Story = { args: { status: 'ALERT_RINGING' } };
export const TodoOnly: Story = { args: { todo: true } };
export const TodoAndRinging: Story = { args: { todo: true, status: 'ALERT_RINGING' } };
export const Speaking: Story = { args: { status: 'ALERT_RINGING', speechState: 'speaking' } };
// A TODO standing from before this ring: the speaker icon joins its pill.
export const HasSpoken: Story = { args: { status: 'ALERT_RINGING', todo: true, speechState: 'spoken' } };
export const LongTitleWithIndicators: Story = {
  args: {
    title: 'my-extremely-long-running-background-process-with-a-very-descriptive-name',
    todo: true,
    status: 'ALERT_RINGING',
  },
};

export const DirtyTool: Story = {
  // `spoken` only exists over a latched ring (`docs/specs/alert.md` -> Pane Header).
  args: { title: 'Editor', toolDirty: true, speechState: 'spoken', status: 'ALERT_RINGING' },
};

/** The Workspace's preview slot minimized: its label marked as the slot (`docs/specs/layout.md` -> Pane header), italic per `PREVIEW_LABEL_CLASS`. */
export const PreviewSlot: Story = { args: { title: 'README.md', preview: true } };

/** A minimized browser counts its tabs beside its display glyph, from two. */
export const BrowserTabs: Story = { args: { title: 'example.com', browserDisplay: 'agent-browser-resize', tabCount: 3 } };

/** Program status after the title (`docs/specs/alert.md` -> UI Contract). */
export const Working: Story = { args: { title: 'claude', phase: 'working' } };
export const Blocked: Story = { args: { title: 'claude', phase: 'blocked', blockedKind: 'permission' } };
/** A TODO from an earlier turn stands while the program waits on the user, but
 *  only the warning triangle shows: the pill returns once the block ends
 *  (`docs/specs/alert.md` → UI Contract). */
export const BlockedOverTodo: Story = { args: { title: 'claude', phase: 'blocked', blockedKind: 'permission', todo: true } };
export const LongTitleBlockedRinging: Story = {
  args: {
    title: 'my-extremely-long-running-background-process-with-a-very-descriptive-name',
    phase: 'blocked',
    todo: true,
    status: 'ALERT_RINGING',
  },
};
