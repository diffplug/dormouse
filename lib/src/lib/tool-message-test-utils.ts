import { keyedToolContent } from '@dor-tools/api/osc';
import { createToolMessageSplitter } from './tool-message-splitter';

/**
 * The OSC 367 bodies in `output`, as a PTY's owner takes them out
 * (`createToolMessageSplitter`), for a test that needs what the owner reads
 * rather than the bytes; the encoders' own tests pin the bytes.
 */
export function toolMessageBodies(output: string): string[] {
  return createToolMessageSplitter()(output).flatMap((part) => (typeof part === 'string' ? [] : [part.tool]));
}

/** The body of `sequence`, which holds exactly one OSC 367. */
export function toolMessageBody(sequence: string): string {
  const bodies = toolMessageBodies(sequence);
  if (bodies.length !== 1) throw new Error(`expected one OSC 367 in ${JSON.stringify(sequence)}`);
  return bodies[0];
}

/** Each OSC 367 in `output` as `<verb>;<json>`, the content a host reads under
 *  `key`; null for one that does not carry it. */
export function toolMessages(output: string, key: string): (string | null)[] {
  return toolMessageBodies(output).map((body) => keyedToolContent(body, key));
}
