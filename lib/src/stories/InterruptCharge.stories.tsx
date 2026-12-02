import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import type { SurfaceKind } from 'dor/commands/types';
import { InterruptChargeModal } from '../components/InterruptCharge';

function InterruptCharge({ count, kind }: { count: number; kind: SurfaceKind }) {
  const [frameEl, setFrameEl] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setFrameEl} className="relative bg-app-bg" style={{ width: 600, height: 400 }}>
      <div className="p-4 font-mono text-sm text-terminal-fg">
        <div>user@dormouse:~$ sleep 100</div>
      </div>
      <InterruptChargeModal count={count} kind={kind} targetElement={frameEl} />
    </div>
  );
}

const meta: Meta<typeof InterruptCharge> = {
  title: 'Modals/InterruptCharge',
  component: InterruptCharge,
  argTypes: {
    count: { control: { type: 'range', min: 1, max: 2 } },
    kind: { control: 'radio', options: ['terminal', 'tool', 'browser'] },
  },
};

export default meta;
type Story = StoryObj<typeof InterruptCharge>;

export const Terminal: Story = { args: { count: 1, kind: 'terminal' } };
export const Tool: Story = { args: { count: 2, kind: 'tool' } };
export const Browser: Story = { args: { count: 2, kind: 'browser' } };
