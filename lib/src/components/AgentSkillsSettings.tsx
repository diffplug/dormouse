import { NotepadIcon } from '@phosphor-icons/react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { modalActionButton } from './design';
import {
  agentSkillsNudge,
  changeAgentSkill,
  dismissAgentSkillsNudge,
  getAgentSkillsSnapshot,
  refreshAgentSkills,
  subscribeToAgentSkills,
} from '../lib/agent-skills-store';
import type { AgentSkillStatus } from '../lib/platform/types';

const STATE_TEXT: Record<AgentSkillStatus['state'], string> = {
  installed: 'Installed',
  outdated: 'Out of date',
  missing: 'Not installed',
  'not-found': 'Not found on this computer',
};

const ACTION: Record<AgentSkillStatus['state'], { op: 'install' | 'remove'; label: string } | null> = {
  installed: { op: 'remove', label: 'Remove' },
  outdated: { op: 'install', label: 'Update' },
  missing: { op: 'install', label: 'Install' },
  'not-found': null,
};

/**
 * Settings → Agent skills: each coding agent's user-level install of the
 * Dormouse skill, and the one action it offers. Asks the host again on open,
 * since `dor skill --install --global` may have changed it since startup.
 */
export function AgentSkillsSettings() {
  const store = useSyncExternalStore(subscribeToAgentSkills, getAgentSkillsSnapshot);
  const [busy, setBusy] = useState(false);
  useEffect(() => void refreshAgentSkills(), []);

  if (store.kind === 'error') return <div className="text-sm text-error">Couldn’t read your agent skills: {store.error}</div>;
  if (store.kind !== 'ready') return <div className="text-sm text-muted">Looking for coding agents…</div>;

  const act = (op: 'install' | 'remove', agent: AgentSkillStatus['id']) => {
    setBusy(true);
    void changeAgentSkill(op, agent).finally(() => setBusy(false));
  };

  return (
    <div className="text-sm">
      <p className="leading-relaxed text-muted">
        Teaches your coding agents to run dev servers in panes you can see, open browser panes you can watch,
        and start sub-agents. Each install adds Dormouse’s two rules to the instructions the agent always loads,
        plus a <code>dormouse</code> skill; both point the agent at <code>dor skill</code> and do nothing outside Dormouse.
      </p>
      <ul className="mt-3 flex flex-col gap-2.5">
        {store.agents.map((agent) => {
          const action = ACTION[agent.state];
          return (
            <li key={agent.id} data-agent-skill={agent.id} data-state={agent.state}>
              <div className="flex items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-foreground">{agent.label}</span>{' '}
                  <span className={agent.state === 'installed' ? 'text-foreground' : 'text-muted'}>· {STATE_TEXT[agent.state]}</span>
                </div>
                {action && (
                  <button
                    type="button"
                    disabled={busy}
                    className={`shrink-0 ${modalActionButton({ tone: action.op === 'install' ? 'primary' : undefined })}`}
                    aria-label={`${action.label} the Dormouse skill for ${agent.label}`}
                    onClick={() => act(action.op, agent.id)}
                  >
                    {action.label}
                  </button>
                )}
              </div>
              {agent.state !== 'not-found' && (
                <div className="font-mono text-xs text-muted">{agent.skillFile} · {agent.instructionsFile}</div>
              )}
            </li>
          );
        })}
      </ul>
      {store.error && <div role="status" className="mt-2 text-error">{store.error}</div>}
      <p className="mt-3 text-xs leading-relaxed text-muted">
        From a terminal: <code>dor skill --install --global</code>, or <code>--remove --global</code>.
      </p>
    </div>
  );
}

/**
 * The Baseboard's nudge while no agent has the skill, or one has an old copy.
 * Opens Settings at Agent skills and goes away until the next launch, whether
 * or not the user installs; renders nothing on a host without them.
 */
export function AgentSkillsIndicator({ onOpen }: { onOpen: () => void }) {
  const nudge = agentSkillsNudge(useSyncExternalStore(subscribeToAgentSkills, getAgentSkillsSnapshot));
  if (!nudge) return null;
  const text = nudge === 'missing' ? 'Agent skills not installed' : 'Agent skills out of date';
  return (
    <button
      type="button"
      data-agent-skills-nudge={nudge}
      title={`${text}: open Settings → Agent skills`}
      className="flex h-6 shrink-0 items-center gap-1 rounded pb-1 font-mono text-sm text-app-fg hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring"
      onClick={() => {
        dismissAgentSkillsNudge();
        onOpen();
      }}
    >
      <NotepadIcon size={14} weight="bold" aria-hidden />
      {text}
    </button>
  );
}
