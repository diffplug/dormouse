/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentSkillsRequest, AgentSkillStatus, PlatformAdapter } from '../lib/platform/types';
import { setPlatform } from '../lib/platform/current';
import { agentSkillsNudge, resetAgentSkills } from '../lib/agent-skills-store';
import { AgentSkillsIndicator, AgentSkillsSettings } from './AgentSkillsSettings';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const agent = (id: AgentSkillStatus['id'], state: AgentSkillStatus['state']): AgentSkillStatus => ({
  id, label: id === 'claude' ? 'Claude Code' : 'Codex', state, skillFile: `~/${id}/SKILL.md`, instructionsFile: `~/${id}/AGENTS.md`,
});

let states: AgentSkillStatus[];
const requests: AgentSkillsRequest[] = [];
let container: HTMLDivElement;
let root: Root;

function host(agentSkills?: PlatformAdapter['agentSkills']) {
  setPlatform({ agentSkills } as PlatformAdapter);
}

beforeEach(() => {
  resetAgentSkills();
  requests.length = 0;
  states = [agent('claude', 'missing'), agent('codex', 'not-found')];
  host(async (request) => {
    requests.push(request);
    if (request.op === 'install') states = states.map((each) => (each.id === request.agent ? { ...each, state: 'installed' } : each));
    return states;
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it('nudges while no found agent has the skill, or any has an old one', () => {
  const nudge = (...agents: AgentSkillStatus[]) => agentSkillsNudge({ kind: 'ready', agents, error: null });
  expect(nudge(agent('claude', 'missing'), agent('codex', 'not-found'))).toBe('missing');
  expect(nudge(agent('claude', 'installed'), agent('codex', 'missing'))).toBeNull();
  expect(nudge(agent('claude', 'installed'), agent('codex', 'outdated'))).toBe('outdated');
  expect(nudge(agent('claude', 'not-found'), agent('codex', 'not-found'))).toBeNull();
});

it('asks once at startup, and the nudge opens Settings and leaves until the next launch', async () => {
  const onOpen = vi.fn();
  await act(async () => root.render(<AgentSkillsIndicator onOpen={onOpen} />));
  const button = container.querySelector<HTMLButtonElement>('[data-agent-skills-nudge="missing"]');
  expect(button?.textContent).toBe('Agent skills not installed');
  expect(requests).toEqual([{ op: 'status' }]);
  await act(async () => button!.click());
  expect(onOpen).toHaveBeenCalledOnce();
  expect(container.querySelector('[data-agent-skills-nudge]')).toBeNull();
  // Still not installed, and still gone.
  await act(async () => root.render(<><AgentSkillsIndicator onOpen={onOpen} /><AgentSkillsSettings /></>));
  expect(container.querySelector('[data-agent-skill="claude"]')?.getAttribute('data-state')).toBe('missing');
  expect(container.querySelector('[data-agent-skills-nudge]')).toBeNull();
});

it('installs from Settings, and the nudge leaves', async () => {
  await act(async () => root.render(<><AgentSkillsIndicator onOpen={() => {}} /><AgentSkillsSettings /></>));
  expect(container.querySelector('[data-agent-skill="codex"]')?.textContent).toContain('Not found on this computer');
  expect(container.querySelector('[data-agent-skill="codex"] button')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-agent-skill="claude"] button')!.click());
  expect(requests.at(-1)).toEqual({ op: 'install', agent: 'claude' });
  expect(container.querySelector('[data-agent-skill="claude"]')?.getAttribute('data-state')).toBe('installed');
  expect(container.querySelector('[data-agent-skills-nudge]')).toBeNull();
});

it('keeps the last state beside a failed change', async () => {
  await act(async () => root.render(<AgentSkillsSettings />));
  host(async () => { throw new Error('EACCES: permission denied'); });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-agent-skill="claude"] button')!.click());
  expect(container.querySelector('[data-agent-skill="claude"]')?.getAttribute('data-state')).toBe('missing');
  expect(container.querySelector('[role="status"]')?.textContent).toContain('EACCES');
});

it('renders nothing on a host without agent skills', async () => {
  host(undefined);
  await act(async () => root.render(<AgentSkillsIndicator onOpen={() => {}} />));
  expect(container.innerHTML).toBe('');
});
