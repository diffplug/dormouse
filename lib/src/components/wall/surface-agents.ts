/**
 * The agent process behind each terminal Surface whose running command is a
 * `CODING_AGENTS` one with chats (`docs/specs/chat.md` -> "Which chat a Surface
 * shows"): `dor` turns its pid into the chat. Only such Surfaces cost a host
 * call, and the host reads its process table at most once per command run.
 */

import { hasTerminal, type Surface } from 'dor/commands/types';
import { CODING_AGENTS } from '../../lib/coding-agents';
import { getPlatform } from '../../lib/platform';
import { commandWatchKey } from '../../lib/terminal-state';

/** Every terminal Surface running an agent with chats gains `agent`; a failed lookup leaves it without. */
export async function attachSurfaceAgents<T extends Surface>(surfaces: T[]): Promise<T[]> {
  const platform = getPlatform();
  if (!platform.terminalContext) return surfaces;
  return Promise.all(surfaces.map(async (surface) => {
    const key = hasTerminal(surface.kind) && surface.commandLine ? commandWatchKey(surface.commandLine) : null;
    const agent = key === null ? undefined : CODING_AGENTS.find((candidate) => candidate.chat && candidate.commands.includes(key));
    if (!agent?.chat || surface.commandStartedAt === undefined) return surface;
    try {
      const found = (await platform.terminalContext!({ op: 'agent', id: surface.id, commands: [...agent.commands], run: surface.commandStartedAt })).agent;
      return found ? { ...surface, agent: { owner: agent.chat, pid: found.pid } } : surface;
    } catch {
      return surface;
    }
  }));
}
