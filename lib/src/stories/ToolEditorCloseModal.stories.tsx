import { useLayoutEffect } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { ToolEditorCloseModalHost } from '../components/ToolEditorCloseModalHost';
import { registerWallHandle, stubWallHandle } from '../components/wall/wall-handles';
import { DEFAULT_WORKSPACE_ID } from '../lib/session-types';
import { cancelEditorClose, confirmToolEditorsClose, decideEditorClose } from '../lib/tool-editor';
import { clearToolDirty, recordToolDirty } from '../lib/tool-dirty-store';
import { requireElement } from './settle-terminals';

/**
 * The desktop "Save changes?" prompt a close of a dirty Tool raises, primed
 * through the stores the close path uses. Each Tool's Wall names it by its
 * target, and no editor or host answers, so a Save fails as an unready one's does.
 */
function EditorClosePrompt({ labels, saveFailed, userGesture = true }: { labels: string[]; saveFailed?: boolean; userGesture?: boolean }) {
  useLayoutEffect(() => {
    const ids = labels.map((_, index) => `story-tool-${index}`);
    const unregister = registerWallHandle(stubWallHandle(DEFAULT_WORKSPACE_ID, {
      ownsSurface: id => ids.includes(id),
      surfaceMeta: id => ({ component: 'tool', tabComponent: 'tool', title: 'file', params: { toolTarget: labels[ids.indexOf(id)] } }),
    }));
    for (const id of ids) recordToolDirty(id, true);
    void confirmToolEditorsClose(ids, userGesture);
    if (saveFailed) void decideEditorClose('save');
    return () => {
      cancelEditorClose();
      unregister();
      for (const id of ids) clearToolDirty(id);
    };
  }, [labels, saveFailed, userGesture]);
  return <ToolEditorCloseModalHost />;
}

const meta: Meta<typeof EditorClosePrompt> = {
  title: 'Modals/ToolEditorCloseModal',
  component: EditorClosePrompt,
  args: { labels: ['README.md'] },
  play: async () => { await requireElement('#save-tool-title', 'Save changes? dialog'); },
};

export default meta;
type Story = StoryObj<typeof EditorClosePrompt>;

export const OneTool: Story = {};

/** A Workspace close naming every dirty Tool it would end. */
export const SeveralTools: Story = {
  args: { labels: ['README.md', 'docs/specs/dor-tool.md', 'screenshot.png'] },
};

/** A Save the editor could not finish keeps the prompt up with the reason. */
export const SaveFailed: Story = {
  args: { saveFailed: true },
  play: async () => { await requireElement('#save-tool-title ~ [role="alert"]', 'save error'); },
};

/** A Tool's own navigation away from a dirty document asks too, with no click
 *  of the user's: no numbers, and Cancel takes the focus. */
export const AskedByTool: Story = {
  args: { userGesture: false },
};
