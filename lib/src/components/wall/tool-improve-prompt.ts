/**
 * The prompt a Tool's Terminal Context copies for improving it. The user
 * pastes it into an agent that acts with their authority, so it states only
 * what the host resolved at launch: a running Tool must have no channel into
 * it. Its announcements, title, page, output, and reported directory never
 * reach it.
 */
import { printableExact } from 'dor/commands/terminal-text';
import { isToolOrigin } from '../../lib/platform/tool-types';
import { isToolParams } from './browser-surface';
import { toolHandlerName } from './tool-navigation';

/** The `dor skill` topic that teaches Dor Tools. */
const TOOLS_SKILL_COMMAND = 'dor skill tools';
const ISSUES_URL = 'https://github.com/diffplug/dormouse/issues';

/** Everything the prompt may say, and nothing else. */
export type ToolImproveFacts = { surfaceId: string } & (
  /** `file` is absent only for a Tool restored from before origins were kept.
   *  An import, always a user Tool, adds `importedBy`, and `entry`, its name in
   *  `file`, only where that differs from `name`. */
  | { kind: 'project' | 'user'; name: string; file?: string; entry?: string; importedBy?: string }
  | { kind: 'builtin'; name: string }
  | { kind: 'anonymous'; command: string }
);

/** The facts a Tool Surface's identity params hold, all of them the host's
 *  launch answer; null for any other Surface. */
export function toolImproveFacts(surfaceId: string, params: unknown): ToolImproveFacts | null {
  if (!isToolParams(params)) return null;
  const { toolName: name, toolScope: scope, toolOrigin: origin, command } = params;
  if (typeof name !== 'string') return typeof command === 'string' ? { surfaceId, kind: 'anonymous', command } : null;
  // The handler name an `open` rule and `dor open --tool` take, not the kind the params hold.
  if (scope === 'builtin') return { surfaceId, kind: 'builtin', name: toolHandlerName(scope, name) ?? name };
  const kind = scope === 'user' ? 'user' : 'project';
  if (!isToolOrigin(origin)) return { surfaceId, kind, name };
  const { file, entry, importedBy } = origin;
  if (kind === 'project' || importedBy === undefined) return { surfaceId, kind, name, file };
  return { surfaceId, kind, name, file, importedBy, ...(entry !== undefined ? { entry } : {}) };
}

/** Code-quoted, with every control and format character and any backtick
 *  spelled out, so one fact stays one line and one span. */
const code = (text: string) => `\`${printableExact(text).replace(/`/g, '\\u0060')}\``;

function factLines(facts: ToolImproveFacts): string[] {
  const surface = `It is running in Surface ${code(facts.surfaceId)}: read its terminal and look at its page there to judge your work.`;
  const skill = `Run ${code(TOOLS_SKILL_COMMAND)} first: it explains how Dor Tools work, and how to see, drive, and reload this one.`;
  switch (facts.kind) {
    case 'builtin': return [
      `This is ${code(facts.name)}, a Dor Tool built into Dormouse, running in Surface ${code(facts.surfaceId)}.`,
      'It cannot be edited in place. The two ways to change it:',
      `- Write a user Tool of my own and select it with an \`open\` rule in my user dormouse.yml. \`dor tool --list\` prints that file's path; ${code(TOOLS_SKILL_COMMAND)} explains Tools, and \`dor open --help\` open rules.`,
      `- Or file an issue at ${ISSUES_URL}.`,
    ];
    case 'anonymous': return [
      'This is an anonymous Dor Tool running in Dormouse: no dormouse.yml declares it.',
      `Its command: ${code(facts.command)}`,
      surface,
      `Declaring it in a dormouse.yml gives it a name and a home. ${skill}`,
    ];
    default: return [
      `This is a Dor Tool running in Dormouse: ${code(facts.name)}, a ${facts.kind} Tool.`,
      facts.file !== undefined
        ? `It is declared in ${code(facts.file)} → ${code(`tools.${facts.entry ?? facts.name}`)}.`
        : `It is declared as ${code(`tools.${facts.name}`)} in a dormouse.yml this Surface did not record; \`dor tool --list\` shows which.`,
      ...(facts.importedBy !== undefined ? [`It is imported as ${code(facts.name)} by ${code(facts.importedBy)}.`] : []),
      surface,
      skill,
    ];
  }
}

export function toolImprovePrompt(facts: ToolImproveFacts): string {
  return [...factLines(facts), '', 'What I want changed:', ''].join('\n');
}
