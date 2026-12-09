import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { ImproveDormouseModal, improveNotePath, improvePrompt, type ImproveDormouseModalProps } from '../components/wall/ImproveDormouseModal';

const TODAY = '2026-12-09';

/** The dialog over an empty Window, closing as the Baseboard would close it. */
function Improve({ onNewNote, onCopy, onOpenRepo }: Pick<ImproveDormouseModalProps, 'onNewNote' | 'onCopy' | 'onOpenRepo'>) {
  const [open, setOpen] = useState(true);
  return <main className="h-screen bg-app-bg">
    {open && <ImproveDormouseModal today={TODAY} onNewNote={onNewNote} onCopy={onCopy} onOpenRepo={onOpenRepo} onClose={() => setOpen(false)} />}
  </main>;
}

const meta = {
  title: 'Modals/ImproveDormouseModal',
  component: Improve,
  args: { onNewNote: fn(async () => {}), onCopy: fn(async () => {}), onOpenRepo: fn(async () => {}) },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Improve>;
export default meta;
type Story = StoryObj<typeof meta>;

const dialog = () => within(document.body).getByRole('dialog', { name: 'Improve Dormouse' });

/** As it first pops up: step 1 is the default, so Enter starts a note. */
export const FirstOpen: Story = {
  play: async () => {
    await waitFor(() => expect(within(dialog()).getByRole('button', { name: /New note/ })).toHaveFocus());
  },
};

/** A copy confirms in place and leaves the dialog open; the prompt names today's note. */
export const CopiedPrompt: Story = {
  play: async ({ args }) => {
    const copy = within(dialog()).getByRole('button', { name: /Copy prompt/ });
    await userEvent.click(copy);
    await expect(args.onCopy).toHaveBeenCalledWith(improvePrompt(improveNotePath(TODAY)));
    await waitFor(() => expect(within(copy).getByRole('status')).toHaveTextContent('Copied'));
    await expect(dialog()).toBeVisible();
  },
};

/** New note closes the dialog over the note it opened. */
export const NoteOpened: Story = {
  play: async ({ args }) => {
    await userEvent.click(within(dialog()).getByRole('button', { name: /New note/ }));
    await expect(args.onNewNote).toHaveBeenCalledWith(TODAY);
    await waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull());
  },
};

/** A failure stays in the dialog, saying why. */
export const NoteRefused: Story = {
  args: { onNewNote: fn(async () => { throw new Error('EACCES: permission denied, mkdir'); }) },
  play: async () => {
    await userEvent.click(within(dialog()).getByRole('button', { name: /New note/ }));
    await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('permission denied'));
  },
};

/** A click outside the dialog closes it, as Settings does. */
export const ClickOutside: Story = {
  play: async () => {
    await userEvent.click(dialog().parentElement!);
    await waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull());
  },
};
