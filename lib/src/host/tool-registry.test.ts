import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  TOOL_DESCRIPTION_LIMIT,
  ToolFileError,
  parseToolFile,
  resolveDedupeKey,
} from './tool-registry';

const REPO = { path: '/repo/dormouse.yml', dir: '/repo', scope: 'repo' as const };
const USER = { path: '/home/me/.config/dormouse/tools.yml', dir: '/home/me/.config/dormouse', scope: 'user' as const };
const IMPORTED = { ...REPO, scope: 'import' as const };

function parse(text: string, opts: Parameters<typeof parseToolFile>[1] = REPO) {
  return parseToolFile(text, opts);
}

describe('Tool descriptions', () => {
  const descriptions = (text: string) => new Map([...parse(text).tools.values()].map(entry => [entry.name, entry.description]));

  const TEXT = `# About this file, not a Tool.
tools:
  # The first entry's comment, which yaml hangs on the map.
  # Second line.
  first:
    run: echo 1
    # A field comment describes the field, not the Tool.
    port: auto

  # A later entry's, on its key.
  second:
    run: echo 2
  third:
    run: echo 3
`;

  it('takes the comment block directly above each entry', () => {
    expect(Object.fromEntries(descriptions(TEXT))).toEqual({
      first: "The first entry's comment, which yaml hangs on the map.\nSecond line.",
      second: "A later entry's, on its key.",
      third: null,
    });
  });

  it('turns tabs into spaces and bounds the length, leaving escaping to the printer', () => {
    const found = descriptions(`tools:\n  # a\tb \u009b31m c\n  x:\n    run: echo\n  # ${'y'.repeat(TOOL_DESCRIPTION_LIMIT + 10)}\n  z:\n    run: echo\n`);
    expect(found.get('x')).toBe('a b \u009b31m c');
    expect(found.get('z')).toHaveLength(TOOL_DESCRIPTION_LIMIT);
    expect(found.get('z')!.endsWith('…')).toBe(true);
  });

  it('counts the limit in code points, so astral text within it stays whole', () => {
    const whole = '\u{1F600}'.repeat(TOOL_DESCRIPTION_LIMIT);
    const long = '\u{1F600}'.repeat(TOOL_DESCRIPTION_LIMIT + 1);
    const found = descriptions(`tools:\n  # ${whole}\n  x:\n    run: echo\n  # ${long}\n  y:\n    run: echo\n`);
    expect(found.get('x')).toBe(whole);
    expect(found.get('y')).toBe(`${'\u{1F600}'.repeat(TOOL_DESCRIPTION_LIMIT - 1)}…`);
  });
});

describe('chats', () => {
  const entry = (chats: string, opts: Parameters<typeof parseToolFile>[1] = USER) =>
    parse(`tools:\n  ttt:\n    run: [node, ttt.mjs, pane, $ARGS]\n    chats: ${chats}\n`, opts);

  it('reads the owner and its command, with $HERE substituted', () => {
    expect(entry('{ owner: t3, run: [node, $HERE/bin/ttt.mjs, chats] }').tools.get('ttt')?.chats)
      .toEqual({ owner: 't3', run: ['node', '/home/me/.config/dormouse/bin/ttt.mjs', 'chats'] });
    expect(entry('{ owner: t3, run: [node, $HERE/ttt.mjs] }', IMPORTED).tools.get('ttt')?.chats?.run).toEqual(['node', '/repo/ttt.mjs']);
  });

  it('reads the marks its coordinator\'s Claude and Codex sessions carry', () => {
    expect(entry('{ owner: t3, run: [x], sessions: { claude: t3-code, codex: T3 Code } }').tools.get('ttt')?.chats?.sessions)
      .toEqual({ claude: 't3-code', codex: 'T3 Code' });
  });

  it('keeps a project file\'s chats from running, with a warning', () => {
    const file = entry('{ owner: t3, run: [node, ttt.mjs] }', REPO);
    expect(file.tools.get('ttt')?.chats).toBeUndefined();
    expect(file.warnings).toEqual([expect.stringContaining("ignoring 'chats'")]);
  });

  it('refuses a malformed declaration, dor\'s own owners, and any other substitution', () => {
    for (const [chats, message] of [
      ['t3', /must be a mapping/],
      ['{ owner: T3, run: [x] }', /chats.owner must be/],
      ['{ owner: claude, run: [x] }', /dor's own/],
      ['{ owner: t3, run: x }', /non-empty argument list/],
      ['{ owner: t3, run: [] }', /non-empty argument list/],
      ['{ owner: t3, run: [x, $CWD] }', /takes only \$HERE/],
      ['{ owner: t3, run: [x], port: 1 }', /not 'port'/],
      ['{ owner: t3, run: [x], sessions: t3-code }', /chats.sessions must be a mapping/],
      ['{ owner: t3, run: [x], sessions: { pi: t3 } }', /takes only claude and codex, not 'pi'/],
      ['{ owner: t3, run: [x], sessions: { claude: "" } }', /chats.sessions.claude must be 1 to 64/],
      ['{ owner: t3, run: [x], sessions: { claude: cli } }', /'cli' marks claude's own sessions/],
      ['{ owner: t3, run: [x], sessions: { claude: sdk-ts } }', /marks claude's own/],
      ['{ owner: t3, run: [x], sessions: { codex: codex-tui } }', /marks codex's own/],
    ] as const) {
      expect(() => entry(chats), chats).toThrow(message);
    }
  });
});

describe('parseToolFile', () => {
  it.each([REPO, USER])('reserves builtin: tool names in $scope configuration', opts => {
    for (const name of ['builtin:markdown', 'builtin:other']) {
      expect(() => parse(`tools:\n  ${name}:\n    run: [viewer]\n`, opts)).toThrow(/'builtin:' prefix is reserved/);
    }
  });

  it('reads an entry with a key template', () => {
    const file = parse(`
tools:
  storybook:
    run: pnpm storybook
    prespawn_dedupe: [storybook, $HERE]
`);
    expect(file.warnings).toEqual([]);
    expect(file.tools.get('storybook')).toEqual({
      name: 'storybook',
      run: 'pnpm storybook',
      render: 'iframe',
      port: 'announced',
      dedupeTemplate: ['storybook', '$HERE'],
      description: null,
    });
  });

  it('reads an agent-browser-screencast renderer, the one that makes a tool agent-drivable', () => {
    const file = parse('tools:\n  harness:\n    run: pnpm dev\n    render: agent-browser-screencast\n');
    expect(file.tools.get('harness')?.render).toBe('agent-browser-screencast');
  });

  it('defaults port selection to announced, so nothing guesses unless asked', () => {
    expect(parse('tools:\n  t:\n    run: x\n').tools.get('t')?.port).toBe('announced');
  });

  it('reads autobind', () => {
    expect(parse('tools:\n  t:\n    run: x\n    port: auto\n').tools.get('t')?.port).toBe('auto');
  });

  it('names the argv element to quote rather than calling the list empty', () => {
    expect(() => parse('tools:\n  t:\n    run: [vite, --port, 3000]\n')).toThrow(/'run' elements must be strings; quote 3000/);
    expect(() => parse('tools:\n  t:\n    run: []\n')).toThrow(/'run' must be a non-empty argument list/);
  });

  it('rejects an unknown port mode', () => {
    expect(() => parse('tools:\n  t:\n    run: x\n    port: 6006\n')).toThrow(/'port' must be one of/);
    expect(() => parse('tools:\n  t:\n    run: x\n    port: first\n')).toThrow(/'port' must be one of/);
  });

  it('rejects an unknown renderer', () => {
    expect(() => parse('tools:\n  t:\n    run: x\n    render: canvas\n')).toThrow(/'render' must be one of/);
  });

  it('treats an absent prespawn_dedupe as no identity at all', () => {
    const file = parse('tools:\n  once:\n    run: echo hi\n');
    expect(file.tools.get('once')?.dedupeTemplate).toBeNull();
  });

  it('accepts a bare scalar as a one-element key', () => {
    const file = parse('tools:\n  clock:\n    run: tock\n    prespawn_dedupe: clock\n', USER);
    expect(file.tools.get('clock')?.dedupeTemplate).toEqual(['clock']);
  });

  it('treats an empty file and a file with no tools as empty, not broken', () => {
    expect(parse('').tools.size).toBe(0);
    expect(parse('# just a comment\n').tools.size).toBe(0);
    expect(parse('other: 1\n').tools.size).toBe(0);
  });

  it('rejects an unknown substitution rather than keeping it as a literal', () => {
    expect(() => parse('tools:\n  t:\n    run: x\n    prespawn_dedupe: [t, $HEER]\n')).toThrow(
      /unknown substitution '\$HEER'/,
    );
  });

  it.each([REPO, USER])('rejects the retired PROJECT_ROOT token as unknown in $scope configuration', opts => {
    expect(() => parse('tools:\n  t:\n    run: x\n    prespawn_dedupe: [t, $PROJECT_ROOT]\n', opts)).toThrow(
      /unknown substitution '\$PROJECT_ROOT'/,
    );
    expect(() => parse('tools:\n  t:\n    run: [x, $PROJECT_ROOT]\n', opts)).toThrow(
      /unknown substitution '\$PROJECT_ROOT'/,
    );
  });

  it('accepts $HERE in a user-global run list and key', () => {
    const file = parse('tools:\n  t:\n    run: [node, $HERE/t.js]\n    prespawn_dedupe: [t, $HERE]\n', USER);
    expect(file.tools.get('t')).toMatchObject({ run: ['node', '$HERE/t.js'], dedupeTemplate: ['t', '$HERE'] });
    expect(file.warnings).toEqual([]);
  });

  it('rejects an unknown reserved prespawn_* field', () => {
    expect(() => parse('tools:\n  t:\n    run: x\n    prespawn_port: true\n')).toThrow(
      /unknown reserved field 'prespawn_port'/,
    );
  });

  it('warns but keeps going for an unknown non-reserved field', () => {
    const file = parse('tools:\n  t:\n    run: x\n    colour: blue\n');
    expect(file.tools.has('t')).toBe(true);
    expect(file.warnings).toEqual([expect.stringContaining("ignoring unknown field 'colour'")]);
  });

  it('warns on a repo-local key with no project scope', () => {
    const file = parse('tools:\n  t:\n    run: x\n    prespawn_dedupe: [t]\n');
    expect(file.warnings).toEqual([expect.stringContaining('no $HERE')]);
    expect(file.tools.get('t')?.dedupeTemplate).toEqual(['t']);
  });

  it('does not warn about project scope for a user-global key', () => {
    expect(parse('tools:\n  t:\n    run: x\n    prespawn_dedupe: [t]\n', USER).warnings).toEqual([]);
  });

  it('warns when different target files would reuse one Tool', () => {
    const file = parse('tools:\n  viewer:\n    run: [viewer, --file=$TARGET]\n    prespawn_dedupe: [viewer]\n', USER);
    expect(file.warnings).toEqual([expect.stringContaining('no $TARGET')]);
    expect(file.tools.get('viewer')?.dedupeTemplate).toEqual(['viewer']);
  });

  it.each([
    '    prespawn_dedupe: [viewer, file=$TARGET]\n',
    '',
  ])('does not warn for target-aware reuse or a fresh Tool: %s', (dedupe) => {
    expect(parse('tools:\n  viewer:\n    run: [viewer, $TARGET]\n' + dedupe, USER).warnings).toEqual([]);
  });

  it('requires a non-empty run', () => {
    expect(() => parse('tools:\n  t:\n    prespawn_dedupe: [t]\n')).toThrow(/'run' is required/);
    expect(() => parse('tools:\n  t:\n    run: "   "\n')).toThrow(/'run' is required/);
  });

  it('rejects structurally wrong documents with the file path in the message', () => {
    expect(() => parse('- a\n- b\n')).toThrow(/\/repo\/dormouse\.yml: expected a mapping/);
    expect(() => parse('tools: 3\n')).toThrow(/'tools' must be a mapping/);
    expect(() => parse('tools:\n  t: 3\n')).toThrow(/entry must be a mapping/);
    expect(() => parse('tools:\n  t:\n    run: x\n    prespawn_dedupe: []\n')).toThrow(/cannot be empty/);
    expect(() => parse('tools:\n  t:\n    run: x\n    prespawn_dedupe: [{a: 1}]\n')).toThrow(/must be strings/);
  });

  // Each field the trust prompt shows or a shell receives: the text shown must
  // be the text that runs (`docs/specs/security-local.md` -> Dor Tool configuration).
  const HIDDEN = [
    ['DEL', '\\x7f'], ['C0', '\\x15'], ['newline', '\\n'], ['tab', '\\t'], ['C1', '\\u009b'],
    ['right-to-left override', '\\u202e'], ['isolate', '\\u2067'], ['right-to-left mark', '\\u200f'],
    ['zero-width space', '\\u200b'], ['byte order mark', '\\ufeff'], ['soft hyphen', '\\u00ad'],
    ['Hangul filler', '\\u3164'], ['no-break space', '\\u00a0'], ['tag character', '\\U000E0041'], ['variation selector', '\\ufe0f'],
  ];
  it.each(HIDDEN)('refuses %s in a string run, an argument, a name, and a key', (_, escape) => {
    expect(() => parse(`tools:\n  t:\n    run: "echo \\"${escape}hi\\""\n`)).toThrow(/run cannot contain terminal control characters or invisible formatting/);
    expect(() => parse(`tools:\n  t:\n    run: [echo, "a${escape}b"]\n`, USER)).toThrow(/run cannot contain/);
    expect(() => parse(`tools:\n  "t${escape}":\n    run: echo\n`)).toThrow(/tool names cannot contain/);
    expect(() => parse(`tools:\n  t:\n    run: echo\n    prespawn_dedupe: [t, "a${escape}b"]\n`)).toThrow(/prespawn_dedupe cannot contain/);
  });

  it('keeps a string run that only YAML line folding ends with a newline', () => {
    expect(parse('tools:\n  t:\n    run: |\n      pnpm dev\n').tools.get('t')?.run).toBe('pnpm dev');
  });

  it('reports malformed YAML as a ToolFileError naming the file', () => {
    expect(() => parse('tools:\n  - [\n')).toThrow(ToolFileError);
    expect(() => parse('tools:\n  - [\n')).toThrow(/\/repo\/dormouse\.yml:/);
  });
});

describe('resolveDedupeKey', () => {
  const entry = (dedupeTemplate: string[] | null) =>
    ({ name: 't', run: 'x', render: 'iframe' as const, port: 'announced' as const, dedupeTemplate });

  it('is null when the entry declared no template', () => {
    expect(resolveDedupeKey(entry(null), { here: '/repo', cwd: '/repo/lib' })).toBeNull();
  });

  it('substitutes the declaring directory and the caller cwd', () => {
    expect(
      resolveDedupeKey(entry(['t', '$HERE', '$CWD']), { here: '/repo', cwd: '/repo/lib' }),
    ).toEqual(['t', '/repo', '/repo/lib']);
  });

  it('substitutes inside a larger string', () => {
    expect(resolveDedupeKey(entry(['tool@$HERE']), { here: '/repo', cwd: '/x' })).toEqual([
      'tool@/repo',
    ]);
  });

  it('keeps two worktrees distinct — the case the list shape exists for', () => {
    const template = ['storybook', '$HERE'];
    const a = resolveDedupeKey(entry(template), { here: '/repo', cwd: '/repo' });
    const b = resolveDedupeKey(entry(template), { here: '/repo.phase-b', cwd: '/repo.phase-b' });
    expect(a).not.toEqual(b);
  });

  it('expands a whole $ARGS element to the arguments, and to nothing without any', () => {
    const template = ['pridm', '$HERE', '$ARGS'];
    expect(resolveDedupeKey(entry(template), { here: '/repo', cwd: '/x', args: ['12', '--draft'] }))
      .toEqual(['pridm', '/repo', '12', '--draft']);
    // A key that gains $ARGS keeps matching the Tool its no-argument launch keyed.
    expect(resolveDedupeKey(entry(template), { here: '/repo', cwd: '/x', args: [] }))
      .toEqual(resolveDedupeKey(entry(['pridm', '$HERE']), { here: '/repo', cwd: '/x' }));
    expect(resolveDedupeKey(entry(template), { here: '/repo', cwd: '/x' })).toEqual(['pridm', '/repo']);
  });

  it('throws rather than emitting the retired $PROJECT_ROOT as a literal', () => {
    expect(() => resolveDedupeKey(entry(['t', '$PROJECT_ROOT']), { here: '/repo', cwd: '/x' })).toThrow(
      /unknown substitution '\$PROJECT_ROOT'/,
    );
  });
});

describe("this repo's own dormouse.yml", () => {
  // Pins the file shipped at the repo root against the parser, so a typo in a
  // substitution or a stray field fails here rather than at `dor tool` time.
  const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
  const file = parseToolFile(readFileSync(join(repoRoot, 'dormouse.yml'), 'utf-8'), {
    path: 'dormouse.yml',
    dir: repoRoot,
    scope: 'repo',
  });

  it('parses with no warnings', () => {
    expect(file.warnings).toEqual([]);
  });

  it('declares the shipped tools', () => {
    expect([...file.tools.keys()].sort()).toEqual([
      'hosted',
      'innerdogfood',
      'one-time',
      'relay',
      'storybook',
      'website',
    ]);
    expect(file.tools.get('storybook')?.run).toBe('pnpm storybook');
    expect(file.tools.get('innerdogfood')?.run).toBe('pnpm innerdogfood');
    // Every Tool is agent-drivable, and the Relay and Hosted sign-ins need the
    // cookies an iframe drops.
    for (const name of ['storybook', 'innerdogfood', 'website', 'relay', 'hosted', 'one-time']) {
      expect(file.tools.get(name)?.render).toBe('agent-browser-screencast');
    }
    // innerdogfood announces, because its dev bridge binds before vite, and
    // one-time because Wrangler's inspector binds beside its Worker; the rest
    // autobind the one port they open.
    for (const name of ['innerdogfood', 'one-time']) {
      expect(file.tools.get(name)?.port).toBe('announced');
    }
    for (const name of ['storybook', 'website', 'relay', 'hosted']) {
      expect(file.tools.get(name)?.port).toBe('auto');
    }
  });

  it('documents every Tool with the comment `dor tool --list` shows', () => {
    for (const entry of file.tools.values()) expect(entry.description, entry.name).toBeTruthy();
  });

  it('scopes every key to the checkout, so parallel worktrees stay distinct', () => {
    for (const entry of file.tools.values()) {
      const a = resolveDedupeKey(entry, { here: '/w/one', cwd: '/w/one' });
      const b = resolveDedupeKey(entry, { here: '/w/two', cwd: '/w/two' });
      expect(a).not.toBeNull();
      expect(a).not.toEqual(b);
    }
  });
});

it('rejects a shell command with a target-only dedupe key at declaration time', () => {
  expect(() => parse('tools:\n  viewer:\n    run: view\n    prespawn_dedupe: [$TARGET]\n'))
    .toThrow('$TARGET in prespawn_dedupe requires an argument-list run');
  expect(() => parse('tools:\n  viewer:\n    run: view\n    prespawn_dedupe: [viewer, $ARGS]\n'))
    .toThrow('$ARGS in prespawn_dedupe requires an argument-list run');
});

it('accepts $ARGS in a key only as a whole element, as in run', () => {
  const file = parse('tools:\n  pridm:\n    run: [node, $HERE/main.ts]\n    prespawn_dedupe: [pridm, $HERE, $ARGS]\n');
  expect(file.tools.get('pridm')?.dedupeTemplate).toEqual(['pridm', '$HERE', '$ARGS']);
  expect(file.warnings).toEqual([]);
  expect(() => parse('tools:\n  pridm:\n    run: [node, $HERE/main.ts]\n    prespawn_dedupe: [pridm, pr-$ARGS]\n'))
    .toThrow("unknown substitution '$ARGS'");
});

it('keeps project associations inert and validates user associations at declaration time', () => {
  expect(parse('open: malformed-but-inert\n').warnings).toEqual([expect.stringContaining('project open rules are ignored')]);
  expect(() => parse('open: nope\n', USER)).toThrow("'open' must be an ordered list");
  expect(() => parse('open:\n  - {match: "*.md", tool: missing}\n', USER))
    .toThrow('defined in this user file');
  expect(() => parse('tools:\n  viewer:\n    run: [viewer]\nopen:\n  - {match: "*.md", tool: viewer, extra: true}\n', USER))
    .toThrow("unknown field 'extra'");
  expect(() => parse('tools:\n  viewer:\n    run: viewer\nopen:\n  - {match: "*.md", tool: viewer}\n', USER))
    .toThrow("open rule for 'viewer' needs an argument-list run");
});

it('rejects an explicit empty tools block while allowing an absent block', () => {
  expect(() => parse('tools:\nopen: []\n', USER)).toThrow("'tools' must be a mapping");
  expect(parse('open: []\n', USER).tools.size).toBe(0);
});

it('names unknown fields on built-in file associations', () => {
  expect(() => parse('open:\n  - {match: "*.md", tool: "builtin:markdown", extra: true}\n', USER))
    .toThrow("open rule for 'builtin:markdown' has an unknown field 'extra' (known: match, tool, preview)");
});

describe('folder rules and preview handlers', () => {
  const VIEWER = 'tools:\n  viewer:\n    run: [viewer]\n  shell:\n    run: viewer\n';
  const rules = (...lines: string[]) => parse(`${VIEWER}open:\n${lines.map(line => `  - ${line}\n`).join('')}`, USER).open;

  it('accepts the built-in handler of each rule\'s kind, for its tool and its preview', () => {
    expect(rules('{match: "*.📁", tool: "builtin:folder", preview: viewer}', '{match: "*.md", tool: viewer, preview: "builtin:markdown"}', '{match: "*.html", tool: "builtin:code"}')).toEqual([
      { match: '*.📁', tool: 'builtin:folder', preview: 'viewer' },
      { match: '*.md', tool: 'viewer', preview: 'builtin:markdown' },
      { match: '*.html', tool: 'builtin:code' },
    ]);
  });

  it.each([
    ['{match: "*.📁", tool: "builtin:image"}', "open rule '*.📁' names builtin:image as its tool, which opens files, but a pattern ending in .📁 matches only folders"],
    ['{match: "*.📁", tool: viewer, preview: "builtin:markdown"}', "open rule '*.📁' names builtin:markdown as its preview"],
    ['{match: "*.📁", tool: "builtin:code"}', "open rule '*.📁' names builtin:code as its tool, which opens files"],
    ['{match: "*", tool: "builtin:folder"}', "open rule '*' names builtin:folder as its tool, which opens folders, but only a pattern ending in .📁 matches folders"],
    ['{match: "*.md", tool: viewer, preview: "builtin:folder"}', "open rule '*.md' names builtin:folder as its preview"],
  ])('rejects a built-in handler of the other kind: %s', (rule, message) => {
    expect(() => rules(rule)).toThrow(message);
  });

  it('validates preview as it validates tool', () => {
    expect(() => rules('{match: "*.md", tool: viewer, preview: missing}')).toThrow("open rule '*.md' needs a preview defined in this user file");
    expect(() => rules('{match: "*.md", tool: viewer, preview: shell}')).toThrow("open rule for 'shell' needs an argument-list run");
    expect(() => rules('{match: "*.md", tool: viewer, preview: 3}')).toThrow('needs a preview defined');
  });
});

describe('imports', () => {
  const IMPORTS = `tools:
  # Local.
  pridm:
    from: pridm
  mine:
    run: [mine]
  prs:
    from: /opt/supertools
    tool: pr-dashboard
open:
  - {match: "*.md", tool: prs, preview: pridm}
`;

  it('yields import entries unresolved, in file order beside declared ones', () => {
    const file = parse(IMPORTS, USER);
    expect([...file.imports.values()]).toEqual([
      { name: 'pridm', from: 'pridm', tool: 'pridm', description: 'Local.' },
      { name: 'prs', from: '/opt/supertools', tool: 'pr-dashboard', description: null },
    ]);
    expect([...file.tools.keys()]).toEqual(['mine']);
    expect(file.names).toEqual(['pridm', 'mine', 'prs']);
    // An import's run is checked once it resolves, not here.
    expect(file.open).toEqual([{ match: '*.md', tool: 'prs', preview: 'pridm' }]);
  });

  it('is user-file only', () => {
    expect(() => parse('tools:\n  pridm:\n    from: pridm\n')).toThrow("tools.pridm: 'from' imports a Tool only in the user file");
    expect(() => parse('tools:\n  pridm:\n    from: pridm\n', IMPORTED)).toThrow("tools.pridm: 'from' imports a Tool only in the user file");
  });

  it('parses an imported file as a project file without the checkout lint', () => {
    const text = 'tools:\n  solo:\n    run: [solo, $TARGET]\n    prespawn_dedupe: solo\nopen:\n  - {match: "*", tool: solo}\n';
    expect(parse(text).warnings).toContain("/repo/dormouse.yml: tools.solo: prespawn_dedupe has no $HERE, so it dedupes across every checkout of this repo");
    const file = parse(text, IMPORTED);
    expect(file.open).toEqual([]);
    expect(file.warnings).toEqual([
      "/repo/dormouse.yml: tools.solo: prespawn_dedupe has no $TARGET, so different files reuse the first file's Tool",
      '/repo/dormouse.yml: project open rules are ignored; configure associations in the user file',
    ]);
  });

  it.each([
    ['    from: pridm\n    run: [x]\n', "exactly one of 'run' or 'from'"],
    ['    from: pridm\n    render: playwright-screencast\n', "an import takes only 'from' and 'tool', not 'render'"],
    ['    from: pridm\n    colour: blue\n', "not 'colour'"],
    ['    from: ""\n', "'from' must name a directory"],
    ['    from: " "\n', "'from' must name a directory"],
    ['    from:\n', "'from' must name a directory"],
    ['    from: [a]\n', "'from' must name a directory"],
    ['    from: ~/tools/pridm\n', "'from' takes no ~ or $; use a path relative to this file"],
    ['    from: $HERE/pridm\n', "'from' takes no ~ or $"],
    ['    from: "pr\\u001bidm"\n', 'from cannot contain'],
    ['    from: "pr\\u200bidm"\n', 'from cannot contain'],
    ['    from: pridm\n    tool: ""\n', "'tool' must be a Tool name"],
    ['    from: pridm\n    tool: 3\n', "'tool' must be a Tool name"],
    ['    from: pridm\n    tool: "a\\u0007b"\n', 'tool cannot contain'],
  ])('rejects a malformed import: %j', (entry, message) => {
    expect(() => parse(`tools:\n  pridm:\n${entry}`, USER)).toThrow(message);
  });
});
