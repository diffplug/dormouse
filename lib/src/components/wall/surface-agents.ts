/**
 * The agent process behind each terminal Surface whose running command is a
 * `CODING_AGENTS` one with chats (`docs/specs/chat.md` -> "Which chat a Surface
 * shows"): `dor` turns its pid into the chat. Only such Surfaces cost a host
 * call, and the host reads its process table at most once per command run.
 */

import type { Surface } from 'dor/commands/types';
import { CODING_AGENTS } from 'dor-lib-common/coding-agents';
import { getPlatform } from '../../lib/platform';
import { commandWatchKey } from '../../lib/terminal-state';

/** A lookup slower than this leaves its row without `agent`, well inside `dor`'s request deadline. */
const AGENT_LOOKUP_MS = 2000;

/** Every terminal Surface running an agent with chats gains `agent`; a failed or slow lookup leaves it without. */
export async function attachSurfaceAgents<T extends Surface>(surfaces: T[]): Promise<T[]> {
  const platform = getPlatform();
  if (!platform.terminalContext) return surfaces;
  return Promise.all(surfaces.map(async (surface) => {
    const key = surface.kind === 'terminal' && surface.commandLine ? commandWatchKey(surface.commandLine) : null;
    const agent = key === null ? undefined : CODING_AGENTS.find((candidate) => candidate.chat && candidate.commands.includes(key));
    if (!agent?.chat || surface.commandStartedAt === undefined) return surface;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const found = await Promise.race([
        platform.terminalContext!({ op: 'agent', id: surface.id, commands: [...agent.commands], run: surface.commandStartedAt }).then((info) => info.agent),
        new Promise<null>((resolve) => { timer = setTimeout(resolve, AGENT_LOOKUP_MS, null); }),
      ]);
      return found ? { ...surface, agent: { owner: agent.chat, pid: found.pid } } : surface;
    } catch {
      return surface;
    } finally {
      clearTimeout(timer);
    }
  }));
}
