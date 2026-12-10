import { describe, expect, it } from 'vitest';
import { isAppMenuChord } from './chords';

const press = (mods: string, key: string, code: string) => ({
  key, code, metaKey: mods.includes('⌘'), ctrlKey: mods.includes('⌃'), altKey: mods.includes('⌥'), shiftKey: mods.includes('⇧'),
});

describe('isAppMenuChord', () => {
  it.each([
    ['⌘', 'q', 'KeyQ'], ['⌘', 'h', 'KeyH'], ['⌥⌘', '˙', 'KeyH'], ['⌘', 'm', 'KeyM'], ['⌃⌘', 'f', 'KeyF'], ['⇧⌘', 'T', 'KeyT'],
    // Russian Е on the T key.
    ['⇧⌘', 'Е', 'KeyT'],
  ])('is macOS %s%s (%s)', (mods, key, code) => {
    expect(isAppMenuChord(press(mods, key, code), true)).toBe(true);
    expect(isAppMenuChord(press(mods, key, code), false)).toBe(false);
  });

  it.each([
    ['⌘', 't', 'KeyT'], ['⌘', 'w', 'KeyW'], ['⌘', 'c', 'KeyC'], ['⌥⇧⌘', 'T', 'KeyT'], ['⇧⌘', 'Q', 'KeyQ'], ['⌃', 'q', 'KeyQ'], ['⌘', 'f', 'KeyF'], ['⌘', 'b', 'KeyB'], ['⌃', 'b', 'KeyB'], ['⇧⌘', 'B', 'KeyB'],
  ])('is not macOS %s%s (%s)', (mods, key, code) => {
    expect(isAppMenuChord(press(mods, key, code), true)).toBe(false);
  });
});
