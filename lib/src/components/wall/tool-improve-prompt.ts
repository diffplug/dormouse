/**
 * The prompt a Tool's Terminal Context copies for improving it
 * (`docs/specs/terminal-context.md` -> Tool context). The user pastes it into
 * an agent that acts with their authority, so it states only what the host
 * resolved at launch: a running Tool must have no channel into it. Its
 * announcements, title, page, output, and reported directory never reach it.
 */
import { isToolOrigin } from '../../lib/platform/tool-types';
import { isToolParams } from './browser-surface';

/** The `dor skill` topic that teaches Dor Tools. */
export const TOOLS_SKILL_COMMAND = 'dor skill tools';
const ISSUES_URL = 'https://github.com/diffplug/dormouse/issues';

/** Everything the prompt may say, and nothing else. */
export type ToolImproveFacts = { surfaceId: string } & (
  /** `file` is absent only for a Tool restored from before origins were kept. */
  | { kind: 'project' | 'user'; name: string; file?: string }
  /** `entry` is its name in `file`, present only where that differs from `name`. */
  | { kind: 'imported'; name: string; file: string; entry?: string; importedBy: string }
  | { kind: 'builtin'; name: string }
  | { kind: 'anonymous'; command: string }
);

/** The facts a Tool Surface's identity params hold, all of them the host's
 *  launch answer; null for any other Surface. */
export function toolImproveFacts(surfaceId: string, params: unknown): ToolImproveFacts | null {
  if (!isToolParams(params)) return null;
  const { toolName: name, toolScope: scope, toolOrigin: origin, command } = params;
  if (typeof name !== 'string') return typeof command === 'string' ? { surfaceId, kind: 'anonymous', command } : null;
  if (scope === 'builtin') return { surfaceId, kind: 'builtin', name };
  const declared = isToolOrigin(origin) ? origin : undefined;
  if (scope === 'user' && declared?.importedBy !== undefined) {
    return { surfaceId, kind: 'imported', name, file: declared.file, importedBy: declared.importedBy,
      ...(declared.entry !== undefined ? { entry: declared.entry } : {}) };
  }
  return { surfaceId, kind: scope === 'user' ? 'user' : 'project', name, ...(declared ? { file: declared.file } : {}) };
}

/** Code-quoted, with any control character spelled out so one fact stays one line. */
const code = (text: string) => `\`${text.replace(/[\x00-\x1f\x7f-\x9f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\``;

const CLOSING = '\nWhat I want changed:\n';

export function toolImprovePrompt(facts: ToolImproveFacts): string {
  const surface = `It is running in Surface ${code(facts.surfaceId)}: read its terminal and look at its page there to judge your work.`;
  const skill = `Run ${code(TOOLS_SKILL_COMMAND)} first: it explains how Dor Tools work, and how to see, drive, and reload this one.`;
  const lines = (() => {
    switch (facts.kind) {
      case 'builtin': return [
        `This is ${code(facts.name)}, a Dor Tool built into Dormouse, running in Surface ${code(facts.surfaceId)}.`,
        'It cannot be edited in place. The two ways to change it:',
        `- Write a user Tool of my own and select it with an \`open\` rule in my user dormouse.yml. \`dor tool --list\` prints that file's path; ${code(TOOLS_SKILL_COMMAND)} explains Tools and open rules.`,
        `- Or file an issue at ${ISSUES_URL}.`,
      ];
      case 'anonymous': return [
        'This is an anonymous Dor Tool running in Dormouse: no dormouse.yml declares it.',
        `Its command: ${code(facts.command)}`,
        surface,
        `Declaring it in a dormouse.yml gives it a name and a home. ${skill}`,
      ];
      case 'imported': return [
        `This is a Dor Tool running in Dormouse: ${code(facts.name)}, a user Tool.`,
        `It is declared in ${code(facts.file)} → ${code(`tools.${facts.entry ?? facts.name}`)}.`,
        `It is imported as ${code(facts.name)} by ${code(facts.importedBy)}.`,
        surface,
        skill,
      ];
      default: return [
        `This is a Dor Tool running in Dormouse: ${code(facts.name)}, a ${facts.kind} Tool.`,
        facts.file !== undefined
          ? `It is declared in ${code(facts.file)} → ${code(`tools.${facts.name}`)}.`
          : `It is declared as ${code(`tools.${facts.name}`)} in a dormouse.yml this Surface did not record; \`dor tool --list\` shows which.`,
        surface,
        skill,
      ];
    }
  })();
  return `${lines.join('\n')}\n${CLOSING}`;
}
