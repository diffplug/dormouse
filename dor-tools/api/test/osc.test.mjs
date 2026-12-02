import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { dehydrateSequence, openSequence, parseToolAnnounce, parseToolDehydrate, parseToolOpen, parseToolSaveReply, parseToolState, readDehydrated, readRehydrateParam, REHYDRATE_PARAM, REHYDRATE_PARAM_LIMIT, rehydrateUrl, serveSequence, withoutRehydrateParam, stateSequence, TOOL_PAYLOAD_LIMIT, TOOL_SAVE_REPLY_LIMIT, toolSaveReply, validToolFragment } from '../dist/osc.js';

const serve = payload => `serve;${JSON.stringify({ v: 1, ...payload })}`;
/** What a host's parser receives: the sequence without `ESC ] 367 ;` and its terminator. */
const content = sequence => /^\x1b\]367;(.*)\x07$/s.exec(sequence)[1];
/** A `rehydrate` value as an independent encoder writes it: Node's base64url of the JSON's UTF-8. */
const b64 = json => Buffer.from(json, 'utf8').toString('base64url');

describe('parseToolAnnounce', () => {
  test('accepts a same-origin serve path and drops authority-changing or malformed paths', () => {
    assert.equal(parseToolAnnounce(serve({ port: 6006, path: '/token/file/a%20b.html?mode=1' }))?.path, '/token/file/a%20b.html?mode=1');
    for (const path of ['https://evil.test/', '//evil.test/', '/\\evil.test/', '/a\nb', 'relative', `/${'a'.repeat(2048)}`]) {
      assert.equal(parseToolAnnounce(serve({ port: 6006, path }))?.path, undefined);
    }
  });

  test('reads a full serve payload', () => {
    assert.deepEqual(parseToolAnnounce(serve({ port: 6006, name: 'Storybook', key: ['storybook', '/repo'], dehydrate: true })), {
      port: 6006, name: 'Storybook', key: ['storybook', '/repo'], dehydrate: true,
    });
  });

  test('defaults the reserved fields when unstated', () => {
    assert.deepEqual(parseToolAnnounce(serve({ port: 4242 })), { port: 4242, name: null, key: null, dehydrate: false });
  });

  test('ignores every verb but serve', () => {
    assert.equal(parseToolAnnounce('dehydrate;{"v":1,"state":{"port":1}}'), null);
    assert.equal(parseToolAnnounce('progress;{"v":1}'), null);
  });

  test('refuses a serve payload without v: 1, as every verb does', () => {
    // A v2 `serve` may reuse a field name for something else, so it is dropped
    // whole rather than read as v1.
    assert.equal(parseToolAnnounce('serve;{"v":1,"port":6006}')?.port, 6006);
    assert.equal(parseToolAnnounce('serve;{"port":6006}'), null);
    for (const v of [2, 0, '1', null]) assert.equal(parseToolAnnounce(serve({ port: 6006, v })), null);
  });

  test('never throws on malformed output', () => {
    for (const input of ['serve;not json', 'serve;[1,2]', 'serve;null', 'serve;', 'serve', '']) {
      assert.equal(parseToolAnnounce(input), null);
    }
  });

  test('rejects a payload past the size cap rather than parsing it', () => {
    assert.equal(parseToolAnnounce(serve({ port: 1, name: 'x'.repeat(8000) })), null);
  });

  test('rejects ports outside the valid range', () => {
    for (const port of [0, -1, 65536, 1.5, '6006']) {
      assert.equal(parseToolAnnounce(serve({ port, name: 'n' }))?.port ?? null, null);
    }
  });

  test('sanitizes the name like every other OSC payload', () => {
    assert.equal(parseToolAnnounce(serve({ port: 1, name: 'Story\x07book\n\nhere' }))?.name, 'Story book here');
  });

  test('clamps an over-long name instead of dropping the announcement', () => {
    assert.equal(parseToolAnnounce(serve({ port: 1, name: 'a'.repeat(500) }))?.name.length, 200);
  });

  test('rejects a key that is not a list of strings, and caps its length', () => {
    for (const key of ['storybook', [1, 2], [], Array(20).fill('x')]) assert.equal(parseToolAnnounce(serve({ key })), null);
  });

  test('returns null when nothing actionable is stated', () => {
    assert.equal(parseToolAnnounce(serve({})), null);
    assert.equal(parseToolAnnounce(serve({ dehydrate: 'no' })), null);
  });

  test('reads a reaping declaration alone as an announcement, selecting no port', () => {
    assert.deepEqual(parseToolAnnounce(serve({ dehydrate: true })), { port: null, name: null, key: null, dehydrate: true });
    // A terminal-only Tool withdraws with `false`, which must replace the last one.
    assert.deepEqual(parseToolAnnounce(serve({ dehydrate: false })), { port: null, name: null, key: null, dehydrate: false });
  });
});

test('parseToolState reads only a v1 boolean', () => {
  assert.deepEqual(parseToolState('state;{"v":1,"dirty":true}'), { dirty: true });
  assert.deepEqual(parseToolState('state;{"v":1,"dirty":false}'), { dirty: false });
  for (const payload of [{ dirty: true }, { v: 2, dirty: true }, { v: 1, dirty: 'false' }, { v: 1 }]) {
    assert.equal(parseToolState(`state;${JSON.stringify(payload)}`), null);
  }
  assert.equal(parseToolState('serve;{"v":1,"dirty":true}'), null);
});

test('the encoders write what the parsers read', () => {
  assert.deepEqual(parseToolAnnounce(content(serveSequence({ port: 6006 }))), { port: 6006, name: null, key: null, dehydrate: false });
  assert.equal(parseToolAnnounce(content(serveSequence({ port: 6006, path: '/token/view' })))?.path, '/token/view');
  for (const dirty of [true, false]) assert.deepEqual(parseToolState(content(stateSequence({ dirty }))), { dirty });
  for (const placement of ['preview', 'current', 'new']) {
    for (const trusted of [true, false]) {
      const value = { path: '/repo/a b.md', in: placement, trusted, fragment: '日本語' };
      assert.deepEqual(parseToolOpen(content(openSequence(value))), value);
    }
  }
  assert.deepEqual(parseToolOpen(content(openSequence({ path: 'C:\\repo\\a.md' }))), { path: 'C:\\repo\\a.md', in: 'new', trusted: false });
});

test('parseToolOpen reads only a v1 absolute local path', () => {
  const open = payload => parseToolOpen(`open;${JSON.stringify(payload)}`);
  assert.deepEqual(open({ v: 1, path: '/a' }), { path: '/a', in: 'new', trusted: false });
  assert.deepEqual(open({ v: 1, path: 'D:/a', in: 'preview', trusted: true }), { path: 'D:/a', in: 'preview', trusted: true });
  for (const payload of [{ path: '/a' }, { v: 2, path: '/a' }, { v: 1 }, { v: 1, path: 'a/b' }, { v: 1, path: 'file:///a' },
    { v: 1, path: 'C:a' }, { v: 1, path: '/a\x07b' }, { v: 1, path: '/a\u009bb' },
    { v: 1, path: `/${'a'.repeat(2048)}` }]) {
    assert.equal(open(payload), null, JSON.stringify(payload));
  }
  assert.equal(parseToolOpen('serve;{"v":1,"path":"/a"}'), null);
});

test('openSequence refuses a path the host would ignore', () => {
  for (const path of ['relative', 'file:///a', '/a\nb']) assert.throws(() => openSequence({ path }), RangeError);
});

test('serveSequence refuses a value the host would ignore', () => {
  for (const port of [0, 65536, 1.5]) assert.throws(() => serveSequence({ port }), RangeError);
  for (const path of ['relative', '//evil.test/', '/a b']) assert.throws(() => serveSequence({ port: 1, path }), RangeError);
});


test('stateSequence rejects runtime non-boolean dirty values', () => {
  for (const dirty of ['true', 1, null, undefined]) assert.throws(() => stateSequence({ dirty }), TypeError);
});

test('open refuses any other placement, a non-boolean trusted, or a bad fragment, in the parser and the encoder', () => {
  for (const extra of [{ in: 'other' }, { in: 'fresh' }, { in: null }, { in: 1 }, { trusted: 'true' }, { trusted: 1 }, { trusted: null },
    { fragment: 3 }, { fragment: 'bad\u009b' }]) {
    assert.equal(parseToolOpen(`open;${JSON.stringify({ v: 1, path: '/a', ...extra })}`), null, JSON.stringify(extra));
    assert.throws(() => openSequence({ path: '/a', ...extra }), TypeError, JSON.stringify(extra));
  }
});

test('serveSequence bounds serialized JSON after escaping a valid path', () => {
  assert.equal(parseToolAnnounce(content(serveSequence({ port: 1, path: '/' + 'a'.repeat(2047) })))?.path.length, 2048);
  assert.throws(() => serveSequence({ port: 1, path: '/' + '"'.repeat(2047) }), RangeError);
});

test('openSequence bounds serialized JSON after escaping a valid path', () => {
  assert.equal(parseToolOpen(content(openSequence({ path: '/' + 'a'.repeat(2047) })))?.path.length, 2048);
  assert.throws(() => openSequence({ path: 'C:' + '\\'.repeat(2046) }), RangeError);
});

test('every wire limit counts UTF-8 bytes, alike in the encoders and the parsers', () => {
  // 'é' is one UTF-16 unit and two UTF-8 bytes: a host in Rust or Go counts the bytes.
  const fits = '/' + 'é'.repeat(1023) + 'a', over = '/' + 'é'.repeat(1024);
  assert.equal(parseToolAnnounce(content(serveSequence({ port: 1, path: fits })))?.path, fits);
  assert.equal(parseToolAnnounce(content(serveSequence({ port: 1, save: fits })))?.save, fits);
  assert.equal(parseToolOpen(content(openSequence({ path: fits })))?.path, fits);
  assert.ok(validToolFragment('é'.repeat(1024)));
  assert.ok(!validToolFragment('é'.repeat(1024) + 'a'));
  const dropped = parseToolAnnounce(serve({ port: 1, path: over, save: over }));
  assert.equal(dropped?.path, undefined);
  assert.equal(dropped?.save, undefined);
  assert.equal(parseToolOpen(`open;${JSON.stringify({ v: 1, path: over })}`), null);
  assert.throws(() => serveSequence({ port: 1, path: over }), RangeError);
  assert.throws(() => serveSequence({ port: 1, save: over }), RangeError);
  assert.throws(() => openSequence({ path: over }), RangeError);
  // A payload of fewer than TOOL_PAYLOAD_LIMIT units but more bytes.
  const key = ['é'.repeat(500), 'é'.repeat(500), 'é'.repeat(500), 'é'.repeat(500), 'é'.repeat(100)];
  const payload = JSON.stringify({ port: 1, key, v: 1 });
  assert.ok(payload.length < TOOL_PAYLOAD_LIMIT && new TextEncoder().encode(payload).length > TOOL_PAYLOAD_LIMIT);
  assert.equal(parseToolAnnounce(`serve;${payload}`), null);
  assert.throws(() => serveSequence({ port: 1, key }), RangeError);
});

test('a serve path or save naming the host\'s rehydrate parameter is ignored, and the encoder refuses it', () => {
  for (const path of ['/view?rehydrate=mine', '/view?a=1&rehydrate', '/view?rehyd%72ate=1', '/view?a=1&rehydrate=x#top']) {
    const announce = parseToolAnnounce(serve({ port: 1, path, save: path }));
    assert.equal(announce?.path, undefined, path);
    assert.equal(announce?.save, undefined, path);
    assert.throws(() => serveSequence({ port: 1, path }), RangeError, path);
    assert.throws(() => serveSequence({ port: 1, save: path }), RangeError, path);
  }
  for (const path of ['/view?xrehydrate=1', '/view#rehydrate=1', '/rehydrate', '/view?a=rehydrate']) {
    assert.equal(parseToolAnnounce(content(serveSequence({ port: 1, path })))?.path, path);
  }
});

test('serve paths reject C1 controls that could terminate or inject OSCs', () => {
  for (let code = 0x80; code <= 0x9f; code++) {
    const path = '/a' + String.fromCharCode(code) + 'b';
    assert.throws(() => serveSequence({ port: 1, path }), RangeError);
    assert.equal(parseToolAnnounce(serve({ port: 1, path }))?.path, undefined);
  }
});

describe('dehydrate', () => {
  test('round-trips a Tool state through the sequence, the host parse, and the parameter', () => {
    const state = { expanded: ['src', 'src/lib'], selected: 'README.md' };
    const parsed = parseToolDehydrate(content(dehydrateSequence(state)));
    // The host keeps the state alone, never the rest of the Tool's message.
    assert.deepEqual(parsed, { state: JSON.stringify(state) });
    assert.deepEqual(parseToolDehydrate(`dehydrate;${JSON.stringify({ v: 1, state, extra: 'dropped' })}`), parsed);
    assert.deepEqual(readDehydrated(new URL(rehydrateUrl('http://127.0.0.1:5/', parsed)).searchParams.get(REHYDRATE_PARAM)), state);
  });

  test('a dehydrate with no state says the Tool kept nothing; false is a state like any other', () => {
    assert.equal(dehydrateSequence(), '\x1b]367;dehydrate;{"v":1}\x07');
    assert.deepEqual(parseToolDehydrate(content(dehydrateSequence())), {});
    assert.deepEqual(parseToolDehydrate(content(dehydrateSequence(false))), { state: 'false' });
    assert.equal(readDehydrated(b64('{"v":1}')), null);
  });

  test('refuses an unknown version, a null state, another verb, and malformed JSON', () => {
    for (const raw of ['{"v":2,"state":1}', '{"state":1}', '{"v":1,"state":null}', '[1]', 'not json', '']) {
      assert.equal(parseToolDehydrate(`dehydrate;${raw}`), null, raw);
      assert.equal(readDehydrated(b64(raw)), null, raw);
    }
    assert.equal(parseToolDehydrate('serve;{"v":1,"state":1}'), null);
  });

  test('a missing, garbage, or oversized parameter reads as none: start from args', () => {
    assert.equal(readDehydrated(undefined), null);
    assert.equal(readDehydrated(b64('{"v":1,"state":')), null);
    const oversized = JSON.stringify({ v: 1, state: 'x'.repeat(TOOL_PAYLOAD_LIMIT) });
    assert.equal(readDehydrated(b64(oversized)), null);
    assert.equal(parseToolDehydrate(`dehydrate;${oversized}`), null);
  });

  test('reads only unpadded base64url of UTF-8 JSON, anything else being nothing held', () => {
    // The same bytes with a bit set that no byte covers, which a lenient decoder ignores.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const trailingBits = json => {
      const value = b64(json);
      assert.notEqual(value.length % 4, 0, json);
      return value.slice(0, -1) + alphabet[alphabet.indexOf(value.at(-1)) | 1];
    };
    for (const json of ['{"v":1,"state":1}', '{"v":1,"state":123}']) assert.equal(Buffer.from(trailingBits(json), 'base64url').toString(), json);
    const json = '{"v":1,"state":{"t":"日本 ~?"},"fragment":"h"}';
    assert.deepEqual(readRehydrateParam(b64(json)), { state: { t: '日本 ~?' }, fragment: 'h' });
    const standard = Buffer.from(json).toString('base64');
    assert.match(standard, /[+/=]/);
    for (const value of [
      standard, `${b64(json)}=`, // another alphabet, padding
      trailingBits('{"v":1,"state":1}'), trailingBits('{"v":1,"state":123}'), // bits past the last byte set
      'A', b64('{"v":1') + 'A'.repeat(1), // a length no bytes encode
      Buffer.from([0x7b, 0xff, 0x7d]).toString('base64url'), // not UTF-8
      b64('not json'), b64('[1]'), b64('{"v":2,"state":1}'), b64('{"v":1,"state":null}'), b64('{"v":1,"fragment":"a\u0007"}'),
      b64(JSON.stringify({ v: 1, state: 'a'.repeat(3072) })), // past the limit
      ` ${b64(json)}`, // whitespace a lenient decoder skips
    ]) assert.equal(readRehydrateParam(value), null, value.slice(0, 60));
  });

  test('escapes the C1 controls JSON leaves raw, so a state string cannot end the sequence', () => {
    const state = { name: 'a\u009cb\u009d\u007fc' };
    const sequence = dehydrateSequence(state);
    assert.ok(!/[\u007f-\u009f]/.test(sequence), JSON.stringify(sequence));
    assert.deepEqual(readDehydrated(b64(JSON.stringify({ v: 1, state: JSON.parse(parseToolDehydrate(content(sequence)).state) }))), state);
  });

  test('the encoder refuses what the host would drop', () => {
    assert.throws(() => dehydrateSequence(null), TypeError);
    assert.throws(() => dehydrateSequence('x'.repeat(TOOL_PAYLOAD_LIMIT)), RangeError);
    // Inside the payload limit, but past 3,072 bytes of JSON: `{"v":1,"state":"…"}` is 18 bytes around it.
    assert.throws(() => dehydrateSequence('\u65e5'.repeat(1019)), /encoded size/);
    assert.doesNotThrow(() => dehydrateSequence('\u65e5'.repeat(1018)));
    // Falsy but present states are states.
    for (const state of [0, false, '', []]) assert.deepEqual(readDehydrated(b64(JSON.stringify({ v: 1, state }))), state);
  });
});

describe('serveSequence reaping options', () => {
  test('announces dehydrate beside the port, or alone', () => {
    assert.deepEqual(parseToolAnnounce(content(serveSequence({ port: 6006, dehydrate: true }))), { port: 6006, name: null, key: null, dehydrate: true });
    assert.deepEqual(parseToolAnnounce(content(serveSequence({ dehydrate: true }))), { port: null, name: null, key: null, dehydrate: true });
  });

  test('refuses an announcement that states nothing, or a path without a port', () => {
    assert.throws(() => serveSequence({}), RangeError);
    assert.deepEqual(parseToolAnnounce(content(serveSequence({ dehydrate: false }))), { port: null, name: null, key: null, dehydrate: false });
    assert.throws(() => serveSequence({ path: '/x', dehydrate: true }), RangeError);
  });
});

describe('serveSequence runtime re-key', () => {
  test('writes a key the parser reads back unchanged, beside a port or alone', () => {
    const key = ['/repo/a.md', 'preview'];
    assert.deepEqual(parseToolAnnounce(content(serveSequence({ port: 6006, key })))?.key, key);
    assert.deepEqual(parseToolAnnounce(content(serveSequence({ key: ['x'] }))), { port: null, name: null, key: ['x'], dehydrate: false });
    const most = Array.from({ length: 8 }, (_, i) => String(i));
    assert.deepEqual(parseToolAnnounce(content(serveSequence({ port: 1, key: most })))?.key, most);
    const longest = ['é'.repeat(512)];
    assert.deepEqual(parseToolAnnounce(content(serveSequence({ port: 1, key: longest })))?.key, longest);
  });

  test('refuses a key the parser would drop or rewrite', () => {
    const refused = [
      'a', [], Array.from({ length: 9 }, (_, i) => String(i)), [1], ['ok', null], [''], ['   '],
      ['a'.repeat(513)], ['a\x07b'], ['a\u009bb'], ['a  b'], [' a'], ['a\nb'],
    ];
    for (const key of refused) assert.throws(() => serveSequence({ port: 1, key }), RangeError, JSON.stringify(key));
  });

  test('an announcement without a key is unchanged byte for byte', () => {
    assert.equal(
      serveSequence({ port: 6006, path: '/x', dehydrate: true }),
      '\x1b]367;serve;{"port":6006,"path":"/x","dehydrate":true,"v":1}\x07',
    );
    assert.equal(serveSequence({ dehydrate: true }), '\x1b]367;serve;{"dehydrate":true,"v":1}\x07');
  });
});

describe('save', () => {
  test('a serve save path is read under the path rule, and a bad one is dropped while the announcement stands', () => {
    assert.equal(parseToolAnnounce(serve({ port: 6006, save: '/9f2c/save?x=1' }))?.save, '/9f2c/save?x=1');
    for (const save of ['//evil.test/save', '/a b', 7]) {
      const announce = parseToolAnnounce(serve({ port: 6006, path: '/view', save }));
      assert.deepEqual(announce, { port: 6006, path: '/view', name: null, key: null, dehydrate: false }, JSON.stringify(save));
    }
  });

  test('serveSequence writes a save path the parser reads back, and refuses one it would drop or one without a port', () => {
    assert.equal(parseToolAnnounce(content(serveSequence({ port: 6006, save: '/tok/save' })))?.save, '/tok/save');
    for (const save of ['relative', '//evil.test/', '/a b']) assert.throws(() => serveSequence({ port: 1, save }), RangeError);
    assert.throws(() => serveSequence({ save: '/tok/save', dehydrate: true }), RangeError);
  });

  test('a reply round-trips, and its error text is control-stripped and bounded', () => {
    assert.deepEqual(parseToolSaveReply(toolSaveReply({ dirty: false })), { dirty: false });
    assert.deepEqual(parseToolSaveReply(toolSaveReply({ dirty: true })), { dirty: true });
    assert.deepEqual(parseToolSaveReply(toolSaveReply({ dirty: true, error: 'disk\x1b]0;x\x07 full' })), { dirty: true, error: 'disk ]0;x full' });
    assert.equal(parseToolSaveReply(JSON.stringify({ v: 1, dirty: true, error: 'e'.repeat(2000) }))?.error.length, 1000);
    assert.equal(parseToolSaveReply(JSON.stringify({ v: 1, dirty: false, error: '\x07' }))?.error, 'Save failed.');
  });

  test('refuses another version, a missing or non-boolean dirty, a non-string error, malformed JSON, or an oversized body', () => {
    for (const body of ['{"v":2,"dirty":false}', '{"dirty":false}', '{"v":"1","dirty":false}', '{"v":1}', '{"v":1,"dirty":"false"}',
      '{"v":1,"dirty":false,"error":3}', '[1]', 'null', 'not json', '', JSON.stringify({ v: 1, dirty: false, pad: 'x'.repeat(TOOL_SAVE_REPLY_LIMIT) })]) {
      assert.equal(parseToolSaveReply(body), null, body.slice(0, 40));
    }
  });

  test('applies the reply limit in UTF-8 bytes including the JSON envelope', () => {
    const prefix = '{"v":1,"dirty":false,"pad":"';
    const suffix = '"}';
    const room = TOOL_SAVE_REPLY_LIMIT - prefix.length - suffix.length;
    const pad = 'é'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2);
    assert.deepEqual(parseToolSaveReply(prefix + pad + suffix), { dirty: false });
    assert.equal(parseToolSaveReply(prefix + pad + 'x' + suffix), null);
  });

  test('the reply encoder refuses what the host would refuse', () => {
    for (const dirty of ['false', 0, null, undefined]) assert.throws(() => toolSaveReply({ dirty }), TypeError);
    assert.throws(() => toolSaveReply({ dirty: true, error: 3 }), TypeError);
    assert.throws(() => toolSaveReply({ dirty: true, error: 'é'.repeat(TOOL_SAVE_REPLY_LIMIT / 2) }), RangeError);
  });
});

describe('rehydrateUrl', () => {
  const held = url => JSON.parse(Buffer.from(new URL(url).searchParams.get(REHYDRATE_PARAM), 'base64url').toString('utf8'));
  test('carries exactly v, the held state, and the fragment an open named', () => {
    const state = '{"mode":"source","top":12}';
    const url = rehydrateUrl('http://127.0.0.1:5/cap/view', { state, fragment: 'set up' });
    assert.match(url, /^http:\/\/127\.0\.0\.1:5\/cap\/view\?rehydrate=[A-Za-z0-9_-]+$/);
    assert.deepEqual(held(url), { v: 1, state: { mode: 'source', top: 12 }, fragment: 'set up' });
    assert.deepEqual(held(rehydrateUrl('http://127.0.0.1:5/', { fragment: 'h' })), { v: 1, fragment: 'h' });
    assert.deepEqual(held(rehydrateUrl('http://127.0.0.1:5/', { state })), { v: 1, state: { mode: 'source', top: 12 } });
    // Falsy states are states.
    for (const value of ['false', '0', '""', '[]']) assert.deepEqual(held(rehydrateUrl('http://127.0.0.1:5/', { state: value })), { v: 1, state: JSON.parse(value) });
  });
  test('appends to an existing query with &, before a hash, leaving the query as spelled', () => {
    const url = rehydrateUrl('http://127.0.0.1:5/cap/view?a=%20b+c#top', { fragment: 'h' });
    assert.match(url, /^http:\/\/127\.0\.0\.1:5\/cap\/view\?a=%20b\+c&rehydrate=[A-Za-z0-9_-]+#top$/);
    assert.deepEqual(held(url), { v: 1, fragment: 'h' });
  });
  test('writes unpadded base64url of the JSON, four characters per three bytes, whatever the text', () => {
    const state = '"日本語 a+b/c?"';
    const value = new URL(rehydrateUrl('http://127.0.0.1:5/x', { state })).searchParams.get(REHYDRATE_PARAM);
    const json = `{"v":1,"state":${state}}`;
    assert.equal(value, b64(json));
    assert.equal(value.length, Math.ceil(Buffer.byteLength(json) * 4 / 3));
  });
  test('past 3,072 bytes of JSON, its value 4,096 characters, drops the state and keeps the fragment', () => {
    // `{"v":1,"state":"…"}` is 18 bytes around the state; 日 is three.
    const at = JSON.stringify('a'.repeat(3072 - 18 - 3) + '日');
    const appended = rehydrateUrl('http://127.0.0.1:5/x', { state: at });
    assert.equal(new URL(appended).search.length, '?rehydrate='.length + REHYDRATE_PARAM_LIMIT);
    assert.deepEqual(held(appended), { v: 1, state: JSON.parse(at) });
    const over = JSON.stringify('a'.repeat(3072 - 18 - 2) + '日');
    assert.equal(rehydrateUrl('http://127.0.0.1:5/x', { state: over }), 'http://127.0.0.1:5/x');
    assert.deepEqual(held(rehydrateUrl('http://127.0.0.1:5/x', { state: over, fragment: 'h' })), { v: 1, fragment: 'h' });
    assert.equal(REHYDRATE_PARAM_LIMIT, 4096);
  });
  test('leaves the URL alone when it holds nothing usable, or not even the fragment fits', () => {
    for (const held of [{}, { state: 'not json' }, { state: 'null' }]) {
      assert.equal(rehydrateUrl('http://127.0.0.1:5/x', held), 'http://127.0.0.1:5/x', JSON.stringify(held));
    }
    // A valid fragment whose every quote JSON doubles.
    const quoted = '"'.repeat(2048);
    assert.ok(validToolFragment(quoted));
    assert.equal(rehydrateUrl('http://127.0.0.1:5/x', { fragment: quoted }), 'http://127.0.0.1:5/x');
  });
});

describe('withoutRehydrateParam', () => {
  test('drops only the rehydrate parameter, keeping the rest of the query as spelled and the hash', () => {
    assert.equal(withoutRehydrateParam('http://127.0.0.1:5/v?a=%20b+c&rehydrate=%7B%7D#top'), 'http://127.0.0.1:5/v?a=%20b+c#top');
    assert.equal(withoutRehydrateParam('http://127.0.0.1:5/v?rehydrate=%7B%7D'), 'http://127.0.0.1:5/v');
    for (const url of ['http://127.0.0.1:5/v?a=1', 'http://127.0.0.1:5/v#rehydrate=1', 'not a url']) assert.equal(withoutRehydrateParam(url), url);
    assert.equal(withoutRehydrateParam(rehydrateUrl('http://127.0.0.1:5/v?a=1', { fragment: 'h' })), 'http://127.0.0.1:5/v?a=1');
  });
});
