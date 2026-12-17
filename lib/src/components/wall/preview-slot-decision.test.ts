/**
 * `decidePreviewSlot` per slot key (`docs/specs/dor-tool.md` -> Preview slot):
 * each key's slot answers alone, and a launch without `--preview` pins a slot
 * of any key that shows its Tool and target.
 */
import { describe, expect, it } from 'vitest';
import { decidePreviewSlot, type PreviewSlotState } from './preview-slot';

const viewer = (file: string) => ({ scope: 'user' as const, name: 'viewer', run: ['view', file] });
const pridm = (pr: string) => ({ name: 'pridm', run: ['node', '/p/main.ts', pr] });

/** A marked slot: `toolPreview` is the key, or `true` for the unkeyed slot. */
function slot(id: string, key: string | true, tool: { scope?: 'user'; name: string; run: string[] }, target?: string, live = true): PreviewSlotState {
  return {
    id, live,
    params: { surfaceType: 'tool', command: tool.run.join(' '), toolArgv: tool.run, toolName: tool.name,
      ...(tool.scope ? { toolScope: tool.scope } : {}), ...(target ? { toolTarget: target } : {}), toolPreview: key },
  };
}

const launch = (overrides: Partial<Parameters<typeof decidePreviewSlot>[0]>): Parameters<typeof decidePreviewSlot>[0] => ({
  preview: true, fresh: false, callerId: 'surface:caller', tool: pridm('12'), target: undefined,
  keyedMatch: () => null, slots: [], ...overrides,
});

const KEY = 'github.com/diffplug/spotless';

describe('decidePreviewSlot per key', () => {
  it('creates a slot for a key the Workspace has none of, whatever other keys hold', () => {
    const slots = [slot('surface:u', true, pridm('12')), slot('surface:b', 'other', pridm('12'))];
    expect(decidePreviewSlot(launch({ slotKey: KEY, slots }))).toEqual({ kind: 'place', pin: null });
  });

  it('retargets only the slot of its own key, the unkeyed slot included', () => {
    const slots = [slot('surface:u', true, pridm('1')), slot('surface:k', KEY, pridm('1'))];
    expect(decidePreviewSlot(launch({ slotKey: KEY, slots }))).toEqual({ kind: 'retarget', id: 'surface:k', rerun: false, own: false });
    expect(decidePreviewSlot(launch({ slots }))).toEqual({ kind: 'retarget', id: 'surface:u', rerun: false, own: false });
  });

  it('keeps a slot already showing the named Tool with the same arguments, which stand for its target', () => {
    const slots = [slot('surface:k', KEY, pridm('12'))];
    expect(decidePreviewSlot(launch({ slotKey: KEY, slots }))).toEqual({ kind: 'existing', id: 'surface:k', quiet: true, pin: false });
    expect(decidePreviewSlot(launch({ slotKey: KEY, slots: [slot('surface:k', KEY, pridm('12'), undefined, false)] })))
      .toEqual({ kind: 'retarget', id: 'surface:k', rerun: true, own: false });
  });

  it('reveals a pinned Tool with the resolved key before any slot', () => {
    const slots = [slot('surface:k', KEY, pridm('1'))];
    expect(decidePreviewSlot(launch({ slotKey: KEY, slots, keyedMatch: () => ({ id: 'surface:pinned' }) })))
      .toEqual({ kind: 'existing', id: 'surface:pinned', quiet: true, pin: false });
  });

  it('retargets a keyed slot from its own Session, answered first, where the unkeyed slot is pinned', () => {
    const keyed = [slot('surface:k', KEY, pridm('12'))];
    expect(decidePreviewSlot(launch({ slotKey: KEY, callerId: 'surface:k', tool: pridm('13'), slots: keyed })))
      .toEqual({ kind: 'retarget', id: 'surface:k', rerun: false, own: true });
    const unkeyed = [slot('surface:u', true, viewer('/r/a.md'), '/r/a.md')];
    expect(decidePreviewSlot(launch({ callerId: 'surface:u', tool: viewer('/r/b.md'), target: '/r/b.md', slots: unkeyed })))
      .toEqual({ kind: 'place', pin: 'surface:u' });
  });

  it('pins, without --preview, a slot of any key showing its named Tool and arguments', () => {
    const slots = [slot('surface:u', true, pridm('1')), slot('surface:k', KEY, pridm('12'))];
    expect(decidePreviewSlot(launch({ preview: false, slots }))).toEqual({ kind: 'existing', id: 'surface:k', quiet: false, pin: true });
    // Other arguments are another target: an ordinary launch.
    expect(decidePreviewSlot(launch({ preview: false, tool: pridm('13'), slots }))).toEqual({ kind: 'place', pin: null });
    // A pinned Tool with its key is the keyed reuse that follows.
    expect(decidePreviewSlot(launch({ preview: false, slots, keyedMatch: () => ({ id: 'surface:pinned' }) }))).toEqual({ kind: 'place', pin: null });
    // From the slot's own Session it is pinned for that reuse.
    expect(decidePreviewSlot(launch({ preview: false, callerId: 'surface:k', slots }))).toEqual({ kind: 'place', pin: 'surface:k' });
  });

  it('pins, without --preview, a keyed slot showing the file, retargeting it to another Tool for that file', () => {
    const slots = [slot('surface:k', KEY, viewer('/r/a.md'), '/r/a.md')];
    expect(decidePreviewSlot(launch({ preview: false, tool: viewer('/r/a.md'), target: '/r/a.md', slots })))
      .toEqual({ kind: 'existing', id: 'surface:k', quiet: false, pin: true });
    expect(decidePreviewSlot(launch({ preview: false, tool: { name: 'code', run: ['code', '/r/a.md'] }, target: '/r/a.md', slots })))
      .toEqual({ kind: 'retarget', id: 'surface:k', rerun: false, own: false });
  });

  it('never matches an anonymous Tool or a --fresh launch to a slot', () => {
    const anonymous = { run: ['node', '/p/main.ts', '12'] };
    const slots = [slot('surface:k', KEY, pridm('12'))];
    expect(decidePreviewSlot(launch({ preview: false, tool: anonymous, slots }))).toEqual({ kind: 'place', pin: null });
    expect(decidePreviewSlot(launch({ preview: false, fresh: true, slots }))).toEqual({ kind: 'place', pin: null });
  });
});
