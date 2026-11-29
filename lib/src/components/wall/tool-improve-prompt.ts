/**
 * The prompt a Tool's Terminal Context copies for improving it. The user
 * pastes it into an agent that acts with their authority, so it states only
 * what the host resolved at launch: a running Tool must have no channel into
 * it. Its announcements, title, page, output, and reported directory never
 * reach it.
 */
import type { ToolOrigin } from 'dor/commands/types';
import { escapeControl, printableExact } from 'dor/commands/terminal-text';
import { isToolParams, toolListIdentity } from './browser-surface';
import { toolHandlerName } from './tool-navigation';

/** Everything the prompt may say, and nothing else. `origin` is absent only
 *  for a Tool restored from before origins were kept. */
export type ToolImproveFacts = { surfaceId: string } & (
  | { kind: 'project' | 'user'; name: string; origin?: ToolOrigin }
  | { kind: 'builtin'; name: string }
  | { kind: 'anonymous'; command: string }
);

/** The facts a Tool Surface's identity params hold, all of them the host's
 *  launch answer; null for any other Surface. */
export function toolImproveFacts(surfaceId: string, params: unknown): ToolImproveFacts | null {
  if (!isToolParams(params)) return null;
  const { toolName: name, toolScope: kind = 'project', toolOrigin: origin } = toolListIdentity(params);
  if (name === undefined) return typeof params.command === 'string' ? { surfaceId, kind: 'anonymous', command: params.command } : null;
  // The handler name an `open` rule and `dor open --tool` take, not the kind the params hold.
  if (kind === 'builtin') return { surfaceId, kind, name: toolHandlerName(kind, name) ?? name };
  return { surfaceId, kind, name, origin };
}

/** Code-quoted, with every control and format character and any backtick
 *  spelled out, so one fact stays one line and one span. */
const code = (text: string) => `\`${printableExact(text).replace(/`/g, escapeControl)}\``;

function factLines(facts: ToolImproveFacts): string[] {
  const surface = `It is running in Surface ${code(facts.surfaceId)}: read its terminal and look at its page there to judge your work.`;
  const skill = 'Run `dor skill tools` first: it explains how Dor Tools work, and how to see, drive, and reload this one.';
  switch (facts.kind) {
    case 'builtin': return [
      `This is ${code(facts.name)}, a Dor Tool built into Dormouse, running in Surface ${code(facts.surfaceId)}.`,
      'It cannot be edited in place. The two ways to change it:',
      '- Write a user Tool of my own and select it with an `open` rule in my user dormouse.yml. `dor tool --list` prints that file\'s path; `dor skill tools` explains Tools, and `dor open --help` open rules.',
      '- Or file an issue at https://github.com/diffplug/dormouse/issues.',
    ];
    case 'anonymous': return [
      'This is an anonymous Dor Tool running in Dormouse: no dormouse.yml declares it.',
      `Its command: ${code(facts.command)}`,
      surface,
      `Declaring it in a dormouse.yml gives it a name and a home. ${skill}`,
    ];
    default: {
      const { name, origin } = facts;
      return [
        `This is a Dor Tool running in Dormouse: ${code(name)}, a ${facts.kind} Tool.`,
        origin
          ? `It is declared in ${code(origin.file)} → ${code(`tools.${origin.entry ?? name}`)}.`
          : `It is declared as ${code(`tools.${name}`)} in a dormouse.yml this Surface did not record; \`dor tool --list\` shows which.`,
        ...(origin?.importedBy !== undefined ? [`It is imported as ${code(name)} by ${code(origin.importedBy)}.`] : []),
        surface,
        skill,
      ];
    }
  }
}

export function toolImprovePrompt(facts: ToolImproveFacts): string {
  return [...factLines(facts), '', 'What I want changed:', ''].join('\n');
}
