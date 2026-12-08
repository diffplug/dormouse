import type { Meta, StoryObj } from '@storybook/react';
import { ClipboardFailureDialog } from '../components/ClipboardFailureDialog';

const REPORT = [
  'time: 2026-10-09T17:42:03.118Z',
  'userAgent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  'textLength: 9',
  'activation: isActive=false hasBeenActive=true',
  'event: click isTrusted=true',
  'document: hasFocus=true visibility=visible',
  'activeElement: button.rounded',
  'input timeline (trusted, oldest first; activation as each arrived):',
  '  -12406ms keydown textarea.xterm-helper-textarea active=true',
  '  -84ms pointerdown:mouse button.rounded active=true',
  '  -84ms mousedown button.rounded active=true',
  '  -2ms pointerup:mouse button.rounded active=true',
  '  -2ms mouseup button.rounded active=true',
  '  -1ms click button.rounded active=false',
  '+1ms navigator.clipboard.writeText: NotAllowedError: The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission. (activation now false)',
  "+1ms execCommand('copy'): returned false, copy event did not fire",
  "+2ms textarea execCommand('copy'): false",
].join('\n');

function ClipboardFailureDialogStory({ count, insecure = false }: { count: number; insecure?: boolean }) {
  return (
    <div className="relative h-[560px] w-[720px] overflow-hidden rounded bg-app-bg font-mono text-terminal-fg">
      <ClipboardFailureDialog failure={{ report: REPORT, count, insecure }} onClose={() => {}} />
    </div>
  );
}

const meta: Meta<typeof ClipboardFailureDialogStory> = {
  title: 'Modals/ClipboardFailureDialog',
  component: ClipboardFailureDialogStory,
};

export default meta;
type Story = StoryObj<typeof ClipboardFailureDialogStory>;

export const FirstFailure: Story = { args: { count: 1 } };

export const Repeated: Story = { args: { count: 3 } };

/** Served over plain http://, where browsers withhold the clipboard. */
export const InsecurePage: Story = { args: { count: 1, insecure: true } };
