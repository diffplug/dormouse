import { getPlatformOrNull } from './platform/current';
import type { AgentSkillsRequest, AgentSkillStatus } from './platform/types';

/**
 * The user-level agent-skill install, as the host last reported it, for
 * Settings → Agent skills and the Baseboard's nudge. Asked once when the first
 * reader subscribes and again on every refresh or change; never polled.
 */
export type AgentSkillsSnapshot =
  | { kind: 'idle' }
  | { kind: 'unsupported' }
  | { kind: 'ready'; agents: AgentSkillStatus[]; error: string | null }
  | { kind: 'error'; error: string };

let snapshot: AgentSkillsSnapshot = { kind: 'idle' };
/** Set by opening Settings from the nudge; never saved, so the next launch nudges again. */
let nudgeDismissed = false;
const listeners = new Set<() => void>();

function publish(next: AgentSkillsSnapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

async function ask(request: AgentSkillsRequest): Promise<void> {
  const agentSkills = getPlatformOrNull()?.agentSkills;
  if (!agentSkills) return publish({ kind: 'unsupported' });
  try {
    publish({ kind: 'ready', agents: await agentSkills.call(getPlatformOrNull(), request), error: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A failed change keeps the last state on screen beside its error.
    publish(snapshot.kind === 'ready' ? { ...snapshot, error: message } : { kind: 'error', error: message });
  }
}

export function refreshAgentSkills(): Promise<void> {
  return ask({ op: 'status' });
}

export function changeAgentSkill(op: 'install' | 'remove', agent: AgentSkillStatus['id']): Promise<void> {
  return ask({ op, agent });
}

export function subscribeToAgentSkills(listener: () => void): () => void {
  listeners.add(listener);
  if (snapshot.kind === 'idle') void refreshAgentSkills();
  return () => listeners.delete(listener);
}

export function getAgentSkillsSnapshot(): AgentSkillsSnapshot {
  return snapshot;
}

/**
 * What the Baseboard says: `outdated` once any install differs from this
 * build's, `missing` while no agent found has one, otherwise nothing. One
 * install is enough, so a user who wants Dormouse in one agent only is not
 * nagged about the others. Nothing once dismissed, until the next launch.
 */
export function agentSkillsNudge(current: AgentSkillsSnapshot): 'missing' | 'outdated' | null {
  if (current.kind !== 'ready' || nudgeDismissed) return null;
  if (current.agents.some((agent) => agent.state === 'outdated')) return 'outdated';
  const found = current.agents.filter((agent) => agent.state !== 'not-found');
  return found.length > 0 && found.every((agent) => agent.state === 'missing') ? 'missing' : null;
}

/** Hide the nudge for the rest of this launch. */
export function dismissAgentSkillsNudge(): void {
  nudgeDismissed = true;
  publish({ ...snapshot });
}

/** Forget the last answer and any dismissal, for a test or story that changes the host; a reader still mounted gets the new host's. */
export function resetAgentSkills(): void {
  snapshot = { kind: 'idle' };
  nudgeDismissed = false;
  if (listeners.size > 0) void refreshAgentSkills();
}
