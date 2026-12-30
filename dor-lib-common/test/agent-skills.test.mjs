import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  agentSkillsStatus,
  BOOTSTRAP_STUB,
  installAgentSkill,
  isAgentSkillsRequest,
  removeAgentSkill,
  SKILL_MD,
  SKILL_REVISION,
  stripStub,
  upsertStub,
} from '../dist/agent-skills.js';
import { LOCAL_FILES } from '../dist/local-files.js';

function withHome(body) {
  const home = mkdtempSync(path.join(tmpdir(), 'dor-agent-skills-'));
  try {
    return body(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const states = (home) => Object.fromEntries(agentSkillsStatus(LOCAL_FILES, home).map((agent) => [agent.id, agent.state]));

test('an agent whose home is absent is not found; one whose home exists is missing', () => withHome((home) => {
  assert.deepEqual(states(home), { claude: 'not-found', codex: 'not-found', gemini: 'not-found' });
  mkdirSync(path.join(home, '.claude'));
  assert.deepEqual(states(home), { claude: 'missing', codex: 'not-found', gemini: 'not-found' });
}));

test('install writes the skill and appends the block beside existing instructions', () => withHome((home) => {
  mkdirSync(path.join(home, '.claude'));
  writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Mine\n');
  assert.equal(installAgentSkill(LOCAL_FILES, home, 'claude'), undefined);
  assert.equal(readFileSync(path.join(home, '.claude', 'skills', 'dormouse', 'SKILL.md'), 'utf8'), SKILL_MD);
  assert.equal(readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), `# Mine\n\n${BOOTSTRAP_STUB}\n`);
  assert.equal(states(home).claude, 'installed');
}));

test('codex reads its skill from ~/.agents and its instructions from ~/.codex', () => withHome((home) => {
  mkdirSync(path.join(home, '.codex'));
  installAgentSkill(LOCAL_FILES, home, 'codex');
  assert.ok(existsSync(path.join(home, '.agents', 'skills', 'dormouse', 'SKILL.md')));
  assert.ok(readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8').includes(BOOTSTRAP_STUB));
  assert.equal(states(home).codex, 'installed');
}));

test('gemini shares codex\'s skill folder, and removing one keeps the skill the other still uses', () => withHome((home) => {
  mkdirSync(path.join(home, '.gemini'));
  mkdirSync(path.join(home, '.codex'));
  installAgentSkill(LOCAL_FILES, home, 'gemini');
  assert.ok(readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8').includes(BOOTSTRAP_STUB));
  assert.deepEqual(states(home), { claude: 'not-found', codex: 'missing', gemini: 'installed' });
  installAgentSkill(LOCAL_FILES, home, 'codex');
  const skill = path.join(home, '.agents', 'skills', 'dormouse', 'SKILL.md');
  removeAgentSkill(LOCAL_FILES, home, 'codex');
  assert.ok(existsSync(skill));
  assert.deepEqual(states(home), { claude: 'not-found', codex: 'missing', gemini: 'installed' });
  removeAgentSkill(LOCAL_FILES, home, 'gemini');
  assert.ok(!existsSync(skill));
  assert.deepEqual(states(home), { claude: 'not-found', codex: 'missing', gemini: 'missing' });
}));

test('a skill or block that differs from this build is outdated, and install brings it current', () => withHome((home) => {
  mkdirSync(path.join(home, '.claude', 'skills', 'dormouse'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'skills', 'dormouse', 'SKILL.md'), 'old');
  assert.equal(states(home).claude, 'outdated');
  installAgentSkill(LOCAL_FILES, home, 'claude');
  assert.equal(states(home).claude, 'installed');
  const claudeMd = path.join(home, '.claude', 'CLAUDE.md');
  writeFileSync(claudeMd, readFileSync(claudeMd, 'utf8').replace('Two rules', 'Three rules'));
  assert.equal(states(home).claude, 'outdated');
}));

test('a later build\'s revision is current here, so an older build leaves it alone', () => withHome((home) => {
  installAgentSkill(LOCAL_FILES, home, 'claude');
  const skill = path.join(home, '.claude', 'skills', 'dormouse', 'SKILL.md');
  const claudeMd = path.join(home, '.claude', 'CLAUDE.md');
  const later = (text) => text.replaceAll(`r${SKILL_REVISION}`, `r${SKILL_REVISION + 1}`).replace('Two rules', 'Three rules');
  writeFileSync(skill, later(SKILL_MD));
  assert.equal(states(home).claude, 'installed');
  writeFileSync(claudeMd, BOOTSTRAP_STUB.replace('Two rules', 'Three rules'));
  assert.equal(states(home).claude, 'outdated', 'an edit at this build\'s revision');
  writeFileSync(claudeMd, later(BOOTSTRAP_STUB));
  assert.equal(states(home).claude, 'installed');
  writeFileSync(skill, SKILL_MD.replaceAll(`r${SKILL_REVISION}`, `r${SKILL_REVISION - 1}`));
  assert.equal(states(home).claude, 'outdated', 'an earlier revision');
}));

// Editing either text without bumping SKILL_REVISION would let another build
// with the same revision call this one's install current, and the reverse.
test('the texts change only with SKILL_REVISION', () => {
  const hash = createHash('sha256').update(BOOTSTRAP_STUB).update(SKILL_MD).digest('hex').slice(0, 12);
  assert.deepEqual({ SKILL_REVISION, hash }, { SKILL_REVISION: 1, hash: '9296f5ced1b7' });
});

test('remove takes the skill, its folder, and the block, keeping the user\'s own text', () => withHome((home) => {
  mkdirSync(path.join(home, '.claude'));
  writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Mine\n');
  installAgentSkill(LOCAL_FILES, home, 'claude');
  assert.equal(removeAgentSkill(LOCAL_FILES, home, 'claude'), undefined);
  assert.ok(!existsSync(path.join(home, '.claude', 'skills', 'dormouse')));
  assert.equal(readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# Mine\n');
  assert.equal(states(home).claude, 'missing');
}));

test('remove deletes an instructions file the block alone made', () => withHome((home) => {
  mkdirSync(path.join(home, '.codex'));
  installAgentSkill(LOCAL_FILES, home, 'codex');
  removeAgentSkill(LOCAL_FILES, home, 'codex');
  assert.ok(!existsSync(path.join(home, '.codex', 'AGENTS.md')));
  assert.ok(existsSync(path.join(home, '.agents', 'skills')));
}));

test('a begin marker without its end refuses, writing nothing', () => withHome((home) => {
  mkdirSync(path.join(home, '.claude'));
  const claudeMd = path.join(home, '.claude', 'CLAUDE.md');
  writeFileSync(claudeMd, '<!-- dor-skill:begin\nhalf\n');
  assert.match(String(installAgentSkill(LOCAL_FILES, home, 'claude')), /malformed dor-skill block/);
  assert.match(String(removeAgentSkill(LOCAL_FILES, home, 'claude')), /malformed dor-skill block/);
  assert.ok(!existsSync(path.join(home, '.claude', 'skills')));
}));

test('stripStub undoes upsertStub around surrounding text', () => {
  for (const original of ['', '# A\n', '# A\n\nbody\n']) {
    const added = upsertStub(original, 'X');
    assert.equal(stripStub(added, 'X'), original);
  }
  assert.equal(stripStub('# A\n', 'X'), null);
  assert.equal(stripStub(`top\n\n${BOOTSTRAP_STUB}\n\nbottom\n`, 'X'), 'top\n\nbottom\n');
});

test('a request names a known op and, to write, a known agent', () => {
  assert.ok(isAgentSkillsRequest({ op: 'status' }));
  assert.ok(isAgentSkillsRequest({ op: 'install', agent: 'codex' }));
  assert.ok(!isAgentSkillsRequest({ op: 'install', agent: 'constructor' }));
  assert.ok(!isAgentSkillsRequest({ op: 'install' }));
  assert.ok(!isAgentSkillsRequest(null));
});
