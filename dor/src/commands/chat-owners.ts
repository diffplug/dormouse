/**
 * The user's Tools that own chats (`docs/specs/chat.md` -> "Tool owners"), asked of the host at most
 * once, and only when a verb needs them.
 */
import { callerWorkingDirectory, requireControlClient } from './shared.js';
import type { CliOptions, ToolOwner, ToolOwners } from './types.js';

/** Each owner from the first Tool to declare it. None without a host; a host that fails to list its
 *  Tools fails the lookup, so no caller takes a claimed session for its agent's. */
export function chatOwners(options: CliOptions): ToolOwners {
  let loaded: Promise<ToolOwner[]> | undefined;
  return () => (loaded ??= (async () => {
    const client = requireControlClient(options);
    if (client instanceof Error) return [];
    const { tools } = await client.toolList({ cwd: callerWorkingDirectory(undefined, options), global: true });
    const owners: ToolOwner[] = [];
    for (const tool of tools) {
      const chats = 'run' in tool ? tool.chats : undefined;
      if (chats && !owners.some(({ owner }) => owner === chats.owner)) {
        owners.push({ owner: chats.owner, tool: tool.name, run: chats.run, ...(chats.sessions ? { sessions: chats.sessions } : {}) });
      }
    }
    return owners;
  })());
}
