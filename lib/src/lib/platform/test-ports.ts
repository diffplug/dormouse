/**
 * Stand-ins for optional platform ports Settings reads — the updater's,
 * managed voice's, and agent skills' — for its stories and tests. Imports no test
 * framework, since the Storybook preview loads it
 * (`lib/src/host/remote/test-burrow-link.ts` keeps the same rule).
 */

import { DEFAULT_MANAGED_VOICE_ID, type ManagedVoicePort, type ManagedVoiceStatus } from './managed-voice-types';
import type { AgentSkillStatus, PlatformAdapter, UpdatesPort, UpdatesSnapshot } from './types';

/** An updater whose last successful check was `checkedAt`; Check now succeeds at once. */
export function makeStubUpdatesPort(checkedAt: number | null): UpdatesPort {
  let snapshot: UpdatesSnapshot = { checkedAt, checking: false };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    checkNow: () => {
      snapshot = { checkedAt: Date.now(), checking: false };
      for (const listener of listeners) listener();
    },
  };
}

/**
 * A managed-voice port with a token saved, or not, and Hosted's last word on
 * the plan; choosing a voice takes, and it speaks nothing.
 */
export function makeStubManagedVoicePort(configured: boolean, notEntitled = false, extra: Partial<ManagedVoiceStatus> = {}): ManagedVoicePort {
  let status = { configured, voiceId: DEFAULT_MANAGED_VOICE_ID, notEntitled, ...extra };
  const listeners = new Set<() => void>();
  return {
    beginEnrollment: async () => ({ ok: true }),
    cancelEnrollment: async () => ({ ok: true }),
    disconnect: async () => {
      status = { ...status, configured: false };
      for (const listener of listeners) listener();
      return { ok: true };
    },
    status: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    configure: async ({ voiceId }) => {
      status = { ...status, voiceId };
      for (const listener of listeners) listener();
      return { ok: true, ...status };
    },
    speak: async () => ({ ok: false, reason: 'a stub speaks nothing' }),
  };
}

/** Agent skills starting at `agents`; Install and Update install, Remove removes, and nothing touches a disk. */
export function makeStubAgentSkills(agents: AgentSkillStatus[]): NonNullable<PlatformAdapter['agentSkills']> {
  let states = agents;
  return async (request) => {
    if (request.op !== 'status') {
      const state = request.op === 'install' ? 'installed' : 'missing';
      states = states.map((agent) => (agent.id === request.agent ? { ...agent, state } : agent));
    }
    return states;
  };
}
