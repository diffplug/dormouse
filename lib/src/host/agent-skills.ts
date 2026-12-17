/**
 * The user-level agent-skill install that Settings → Agent skills shows and
 * changes, over the module `dor skill --install --global` runs
 * (`docs/specs/dor-cli.md` -> "Agent Skill"). Both hosts bundle it; the
 * standalone sidecar as `agent-skills.cjs`.
 */
import { homedir } from 'node:os';
import { LOCAL_FILES } from 'dor-lib-common';
import {
  agentSkillsStatus,
  installAgentSkill,
  isAgentSkillsRequest,
  removeAgentSkill,
  type AgentSkillStatus,
} from 'dor-lib-common/agent-skills';

/** Answers every request with the state after it. `request` arrives from the webview realm. */
export function agentSkills(request: unknown, home = homedir()): AgentSkillStatus[] {
  if (!isAgentSkillsRequest(request)) throw new Error('unknown agent skills request');
  if (request.op !== 'status') {
    const change = request.op === 'install' ? installAgentSkill : removeAgentSkill;
    const failed = change(LOCAL_FILES, home, request.agent);
    if (failed) throw failed;
  }
  return agentSkillsStatus(LOCAL_FILES, home);
}
