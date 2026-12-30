import { describe, expect, it } from 'vitest';
import { commitToolHistory, linkOpenNeedsConfirmation, toolHistory, trustedOpenStands } from './tool-navigation';
import { directoryOf } from '../../lib/tool-open-requests';

const location = (target: string, state?: string) => ({ target, cwd: '/repo', handler: 'builtin:markdown', scope: 'builtin' as const, ...(state ? { state } : {}) });
describe('Tool document history', () => {
  it('keeps the state of the entry left, traverses locally, and drops the forward branch on a new visit', () => {
    const a = location('/repo/a.md', '1'), b = location('/repo/b.md'), c = location('/repo/c.png');
    const ab = commitToolHistory(null, a, b);
    const back = commitToolHistory(ab, { ...b, state: '2' }, a, 0);
    expect(back.entries[1].state).toBe('2');
    const branch = commitToolHistory(back, a, c);
    expect(branch).toEqual({ entries: [a, c], index: 1 });
    expect(ab.entries[1]).toEqual(b);
  });
  it('bounds history and accepts only an in-range cursor', () => {
    let history = commitToolHistory(null, location('0'), location('1'));
    for (let i = 2; i < 120; i++) history = commitToolHistory(history, location(String(i - 1)), location(String(i)));
    expect(history.entries).toHaveLength(100);
    expect(history.index).toBe(99);
    expect(history.entries[0].target).toBe('20');
    expect(toolHistory({ toolHistory: { entries: [], index: 0 } })).toBeNull();
  });
  it('takes the document directory on either host platform, including filesystem roots', () => {
    expect(directoryOf('/a.md')).toBe('/');
    expect(directoryOf('/repo/docs/a.md')).toBe('/repo/docs');
    expect(directoryOf('C:\\a.md')).toBe('C:\\');
    expect(directoryOf('C:\\repo\\a.md')).toBe('C:\\repo');
  });
});

describe('which document links wait for confirmation', () => {
  // Every built-in but `code` and `folder`, whether or not it supports the target.
  const rendering = ['markdown', 'image', 'html', 'media'];
  it('asks before a page that runs its own script, under any handler that would render it', () => {
    for (const target of ['/x/page.html', '/x/PAGE.HTM', '/x/diagram.svg', 'C:\\x\\page.html']) {
      for (const kind of rendering) expect(linkOpenNeedsConfirmation('builtin', kind, target), `${kind} ${target}`).toBe(true);
      expect(linkOpenNeedsConfirmation('user', 'viewer', target), target).toBe(true);
    }
  });
  it('opens inert targets, and active ones shown as source or as a folder, on the click alone', () => {
    for (const target of ['/x/notes.md', '/x/a.txt', '/x/photo.png', '/x/anim.gif', '/x/clip.mp4', '/x/script.js', '/x/feed.xml', '/x/doc.pdf', '/x/README']) {
      for (const kind of rendering) expect(linkOpenNeedsConfirmation('builtin', kind, target), `${kind} ${target}`).toBe(false);
    }
    expect(linkOpenNeedsConfirmation('builtin', 'code', '/x/page.html')).toBe(false);
    expect(linkOpenNeedsConfirmation('builtin', 'folder', '/x/site.html')).toBe(false);
  });
});

describe('which trusted opens stand', () => {
  it('only a file inside the folder the Tool shows, on either host platform', () => {
    expect(trustedOpenStands('/repo/docs', '/repo/docs/page.html')).toBe(true);
    expect(trustedOpenStands('/repo/docs/', '/repo/docs/sub/page.html')).toBe(true);
    expect(trustedOpenStands('C:\\repo\\docs', 'C:\\repo\\docs\\page.html')).toBe(true);
    // A sibling sharing the name's prefix, the folder itself, and anywhere else.
    expect(trustedOpenStands('/repo/docs', '/repo/docs-other/page.html')).toBe(false);
    expect(trustedOpenStands('/repo/docs', '/repo/docs')).toBe(false);
    expect(trustedOpenStands('/repo/docs', '/elsewhere/page.html')).toBe(false);
    // A Tool showing a file, or nothing, has no list to pick from; nor does a root.
    expect(trustedOpenStands('/repo/a.md', '/elsewhere/page.html')).toBe(false);
    expect(trustedOpenStands(undefined, '/repo/page.html')).toBe(false);
    expect(trustedOpenStands('/', '/page.html')).toBe(false);
  });
});
