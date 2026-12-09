import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLayout, printLayout } from '../dist/layout-expression.js';

const leaf = (ref) => ({ kind: 'leaf', ref });
const parsed = (text) => {
  const result = parseLayout(text);
  assert.equal(result.ok, true, result.message);
  return result.node;
};
const failure = (text) => {
  const result = parseLayout(text);
  assert.equal(result.ok, false, `expected '${text}' to fail`);
  return result.message;
};

test('| lays operands side by side and / stacks them, n-ary, with unshared operands dividing what is left', () => {
  assert.deepEqual(parsed('surface:1'), leaf('surface:1'));
  assert.deepEqual(parsed('(surface:1)'), leaf('surface:1'));
  assert.deepEqual(parsed('rest | surface:5'), {
    kind: 'split', dir: 'row', children: [{ node: { kind: 'rest' }, weight: 0.5 }, { node: leaf('surface:5'), weight: 0.5 }],
  });
  const stacked = parsed('a 50% / b / c');
  assert.equal(stacked.dir, 'col');
  assert.deepEqual(stacked.children.map((child) => child.weight), [0.5, 0.25, 0.25]);
  assert.deepEqual(parsed('surface:self|(surface:focused/surface:3)'), {
    kind: 'split', dir: 'row', children: [
      { node: leaf('surface:self'), weight: 0.5 },
      { node: { kind: 'split', dir: 'col', children: [{ node: leaf('surface:focused'), weight: 0.5 }, { node: leaf('surface:3'), weight: 0.5 }] }, weight: 0.5 },
    ],
  });
});

test('errors say what is wrong and at which column', () => {
  assert.match(failure(''), /expected a surface handle, 'rest', or '\(' at column 1, found the end/);
  assert.match(failure('a | b / c'), /cannot mix '\|' and '\/'.* at column 7, found '\/'/);
  assert.match(failure('rest | (rest / a)'), /'rest' may appear only once at column 9/);
  assert.match(failure('a 50%'), /a share needs a sibling/);
  assert.match(failure('(a 50%) | b'), /a share needs a sibling/);
  assert.match(failure('a 100% | b'), /whole percentage from 1 to 99 before '%' at column 3, found '100'/);
  assert.match(failure('a 33.5% | b'), /whole percentage from 1 to 99/);
  assert.match(failure('a 0% | b'), /whole percentage from 1 to 99/);
  assert.match(failure('a 30% | b 30%'), /add up to 60%, not 100%; leave one operand without a share/);
  assert.match(failure('a 60% | b 60% | c 60%'), /add up to 180%, not 100%/);
  assert.match(failure('a toString b'), /expected '\|', '\/', or the end; a share is written '40%' at column 3, found 'toString'/);
  assert.match(failure('a 60% | b 40% | c'), /add up to 100%, leaving nothing for its 1 operand\(s\) without a share/);
  assert.match(failure('a 98% | b | c | d'), /add up to 98%, leaving less than 1% each for its 3 operand\(s\) without a share/);
  assert.equal(parsed('a 97% | b | c | d').children.at(-1).weight, 0.01);
  assert.match(failure('a 50 | b'), /expected '\|', '\/', or the end; a share is written '40%' at column 3, found '50'/);
  assert.match(failure('a % | b'), /whole percentage before '%' at column 3/);
  assert.match(failure('(a | b'), /expected '\)' \(closing the '\(' at column 1\) at column 7, found the end/);
  assert.match(failure('a | b)'), /unmatched '\)' at column 6/);
  assert.match(failure('a |'), /expected a surface handle.* at column 4, found the end/);
  assert.match(failure('| a'), /expected a surface handle.* at column 1, found '\|'/);
});

test('printing gives whole percentages summing to 100, parenthesizing only nested splits', () => {
  assert.equal(printLayout(leaf('surface:1')), 'surface:1');
  assert.equal(printLayout({
    kind: 'split', dir: 'row', children: [
      { node: leaf('surface:1'), weight: 0.5 },
      { node: { kind: 'split', dir: 'col', children: [{ node: leaf('surface:3'), weight: 0.6 }, { node: leaf('surface:4'), weight: 0.4 }] }, weight: 0.5 },
    ],
  }), 'surface:1 50% | (surface:3 60% / surface:4 40%) 50%');
  assert.equal(printLayout(parsed('a | b | c')), 'a 34% | b 33% | c 33%');
  const row = (...weights) => ({ kind: 'split', dir: 'row', children: weights.map((weight, i) => ({ node: leaf(`s${i}`), weight })) });
  assert.equal(printLayout(row(0.001, 0.001, 0.998)), 's0 1% | s1 1% | s2 98%');
  assert.equal(printLayout(row(1, 1, 1, 1, 1, 1, 1)), 's0 15% | s1 15% | s2 14% | s3 14% | s4 14% | s5 14% | s6 14%');
});

test('a printed layout parses back to the same tree, up to rounding', () => {
  const trees = [
    'surface:1 50% | (surface:3 60% / surface:4 40%) 50%',
    'rest 70% / surface:5 30%',
    '(a / b / c) 25% | (d | e) 50% | f 25%',
    'a 13% | b 21% | (c 2% / (d | e 90%) 98%) 66%',
  ];
  for (const text of trees) {
    const first = parsed(text);
    const again = parsed(printLayout(first));
    assert.equal(printLayout(again), printLayout(first), text);
    const weights = (node) => node.kind === 'split' ? node.children.flatMap((child) => [child.weight, ...weights(child.node)]) : [];
    const a = weights(first);
    const b = weights(again);
    assert.equal(a.length, b.length);
    a.forEach((weight, i) => assert.ok(Math.abs(weight - b[i]) <= 0.01, `${text}: ${weight} vs ${b[i]}`));
  }
});
