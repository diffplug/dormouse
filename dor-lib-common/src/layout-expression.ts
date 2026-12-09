/**
 * The one-line layout expression `dor list` prints and `dor arrange` reads
 * (`docs/specs/dor-cli.md` -> "Current Implemented Commands"): `a 50% | (b / c) 50%`.
 *
 * ```
 * expr  := term ( ('|' term)+ | ('/' term)+ )?
 * term  := atom share?
 * atom  := HANDLE | 'rest' | '(' expr ')'
 * share := INTEGER '%'
 * ```
 *
 * `|` lays its operands side by side (left to right), `/` stacks them (top to
 * bottom). Mixing them at one level needs parentheses: there is no precedence.
 * The tree is neutral, so the CLI parses without the tiling engine.
 */

export type LayoutNode =
  | { kind: 'leaf'; ref: string }
  | { kind: 'rest' }
  | { kind: 'split'; dir: 'row' | 'col'; children: LayoutChild[] };

/** `weight` is positive; a parsed split's weights sum to 1. */
export interface LayoutChild {
  node: LayoutNode;
  weight: number;
}

export type LayoutParseResult = { ok: true; node: LayoutNode } | { ok: false; message: string };

type Token = { text: string; column: number };

const OPERATOR: ReadonlyMap<string, 'row' | 'col'> = new Map([['|', 'row'], ['/', 'col']]);

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /[|/()%]|[^\s|/()%]+/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    tokens.push({ text: match[0], column: match.index + 1 });
  }
  return tokens;
}

class LayoutSyntaxError extends Error {}

/** Parse a layout expression; a failure says what is wrong and at which column. */
export function parseLayout(text: string): LayoutParseResult {
  const tokens = tokenize(text);
  let index = 0;
  let restSeen = false;
  const end = { text: '', column: text.length + 1 };
  const peek = (): Token => tokens[index] ?? end;
  const fail = (what: string, at: Token = peek()): never => {
    const found = at === end ? 'the end of the expression' : `'${at.text}'`;
    throw new LayoutSyntaxError(`${what} at column ${at.column}, found ${found}`);
  };

  /** A term: its node, and its share in percent when it has one. */
  const term = (): { node: LayoutNode; share?: number; at: Token } => {
    const at = peek();
    let node: LayoutNode;
    if (at.text === '(') {
      index += 1;
      node = expr();
      if (peek().text !== ')') fail(`expected ')' (closing the '(' at column ${at.column})`);
      index += 1;
    } else if (at === end || OPERATOR.has(at.text) || at.text === ')' || at.text === '%') {
      return fail("expected a surface handle, 'rest', or '('");
    } else {
      index += 1;
      if (at.text === 'rest') {
        if (restSeen) fail("'rest' may appear only once", at);
        restSeen = true;
        node = { kind: 'rest' };
      } else {
        node = { kind: 'leaf', ref: at.text };
      }
    }
    if (peek().text === '%') fail("expected a whole percentage before '%'");
    if (tokens[index + 1]?.text !== '%') return { node, at };
    const value = peek();
    if (!/^\d+$/.test(value.text) || Number(value.text) < 1 || Number(value.text) > 99) {
      fail("expected a share: a whole percentage from 1 to 99 before '%'", value);
    }
    index += 2;
    return { node, share: Number(value.text), at };
  };

  const expr = (): LayoutNode => {
    const first = term();
    const operator = peek().text;
    const dir = OPERATOR.get(operator);
    if (!dir) {
      if (first.share !== undefined) fail('a share needs a sibling: put it on an operand of | or /', first.at);
      return first.node;
    }
    const terms = [first];
    while (OPERATOR.has(peek().text)) {
      if (peek().text !== operator) {
        fail(`cannot mix '|' and '/' at one level; parenthesize one side, e.g. 'a | (b / c)'`);
      }
      index += 1;
      terms.push(term());
    }
    return { kind: 'split', dir, children: resolveShares(terms, operator) };
  };

  const resolveShares = (terms: Array<{ node: LayoutNode; share?: number; at: Token }>, operator: string): LayoutChild[] => {
    const given = terms.filter((t) => t.share !== undefined);
    const total = given.reduce((sum, t) => sum + t.share!, 0);
    const unshared = terms.length - given.length;
    const left = 100 - total;
    if (unshared === 0 && left !== 0) {
      fail(`the shares in this '${operator}' split add up to ${total}%, not 100%; leave one operand without a share and it takes what is left`, terms[0].at);
    }
    // An unshared operand gets at least 1%, the least a share can say, so a
    // printed result never differs from the request.
    if (unshared > 0 && left < unshared) {
      fail(`the shares in this '${operator}' split add up to ${total}%, leaving ${left <= 0 ? 'nothing' : 'less than 1% each'} for its ${unshared} operand(s) without a share`, terms[0].at);
    }
    return terms.map((t) => ({ node: t.node, weight: (t.share ?? left / unshared) / 100 }));
  };

  try {
    if (tokens.length === 0) fail("expected a surface handle, 'rest', or '('");
    const node = expr();
    if (index < tokens.length) {
      fail(peek().text === ')' ? "unmatched ')'" : "expected '|', '/', or the end; a share is written '40%'");
    }
    return { ok: true, node };
  } catch (error) {
    if (error instanceof LayoutSyntaxError) return { ok: false, message: error.message };
    throw error;
  }
}

/** Whole percentages for `weights`, each at least 1, summing to exactly 100
 *  (largest remainder). */
function wholePercentages(weights: readonly number[]): number[] {
  const sum = weights.reduce((total, weight) => total + weight, 0);
  const exact = weights.map((weight) => (sum > 0 ? (weight / sum) * 100 : 100 / weights.length));
  const out = exact.map((value) => Math.max(1, Math.floor(value)));
  let diff = 100 - out.reduce((total, value) => total + value, 0);
  const byRemainder = exact.map((_, i) => i).sort((a, b) => (exact[b] - out[b]) - (exact[a] - out[a]));
  for (let k = 0; diff > 0; k += 1, diff -= 1) out[byRemainder[k % out.length]] += 1;
  while (diff < 0) {
    let pick = -1;
    for (let i = 0; i < out.length; i += 1) {
      if (out[i] > 1 && (pick < 0 || out[i] - exact[i] > out[pick] - exact[pick])) pick = i;
    }
    out[pick] -= 1;
    diff += 1;
  }
  return out;
}

/** Print a layout: every split's shares as whole percentages summing to 100,
 *  nested splits parenthesized, none at the top level. */
export function printLayout(node: LayoutNode): string {
  const print = (n: LayoutNode, nested: boolean): string => {
    if (n.kind === 'leaf') return n.ref;
    if (n.kind === 'rest') return 'rest';
    const shares = wholePercentages(n.children.map((child) => child.weight));
    const body = n.children
      .map((child, i) => `${print(child.node, true)} ${shares[i]}%`)
      .join(n.dir === 'row' ? ' | ' : ' / ');
    return nested ? `(${body})` : body;
  };
  return print(node, false);
}
