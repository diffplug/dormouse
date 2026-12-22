import { clusters, clusterWidth, displayWidth } from "dor/commands/picker-core";

/** `text` word-wrapped to `width` columns, as a terminal program wraps its
 *  prose; xterm.js would break mid-word. */
export function wrap(text: string, width: number): string[] {
  if (width <= 1) return [text];
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (!line) {
      line = word;
    } else if (displayWidth(line) + 1 + displayWidth(word) <= width) {
      line += " " + word;
    } else {
      out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  return out.length > 0 ? out : [""];
}

/** `line` less its last grapheme cluster, and the echo that erases every
 *  column the cluster fills; null for an empty line. */
export function backspace(line: string): { line: string; echo: string } | null {
  const last = clusters(line).pop();
  if (!last) return null;
  const back = "\b".repeat(clusterWidth(last));
  return { line: line.slice(0, -last.length), echo: `${back}${" ".repeat(back.length)}${back}` };
}
