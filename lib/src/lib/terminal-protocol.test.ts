import { describe, expect, it, vi } from 'vitest';
import {
  CLIPBOARD_OFFER_LIMIT,
  collectTerminalClipboardOffers,
  collectTerminalProtocolResponses,
  collectTerminalSemanticEvents,
  formatOscColorResponse,
  ITERM2_DEVICE_ATTRIBUTES_RESPONSE,
  TerminalProtocolParser,
} from './terminal-protocol';
import { MAX_CWD_LENGTH, commandWatchKey, createTerminalPaneState, deriveHeader, reduceTerminalState, type TerminalSemanticEvent } from './terminal-state';

describe('TerminalProtocolParser', () => {
  it('parses and strips standalone terminal bells', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('before\x07after');

    expect(result.visibleData).toBe('beforeafter');
    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'BEL', title: 'Terminal bell', body: null } },
    ]);
  });

  it('collapses repeated standalone terminal bells in one parse batch', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x07before\x07after\x07');

    expect(result.visibleData).toBe('beforeafter');
    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'BEL', title: 'Terminal bell', body: null } },
    ]);
  });

  it('parses and strips OSC 9 notifications', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process(`before\x1b]9;Build finished\x07after`);

    expect(result.visibleData).toBe('beforeafter');
    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'OSC 9', title: null, body: 'Build finished' } },
    ]);
    expect(collectTerminalSemanticEvents(result.events)).toEqual([
      {
        type: 'title',
        title: { title: 'Build finished', source: 'osc9', updatedAt: expect.any(Number) },
      },
    ]);
  });

  it('drops direction controls from OSC 9 and OSC 777 text', () => {
    expect(new TerminalProtocolParser().process('\x1b]777;notify;⁦T⁩;run ‮gnp.exe‬\x07').events).toEqual([
      { kind: 'notification', notification: { source: 'OSC 777', title: 'T', body: 'run gnp.exe' } },
    ]);
    expect(new TerminalProtocolParser().process('\x1b]9;‏\x07').events).toEqual([]);
  });

  it('does not add terminal bell detail for the BEL terminator of a supported OSC notification', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]9;Build finished\x07');

    expect(result.visibleData).toBe('');
    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'OSC 9', title: null, body: 'Build finished' } },
    ]);
  });

  it('prefers richer OSC notification detail over an extra terminal bell in the same batch', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('before\x1b]9;Build finished\x07\x07after');

    expect(result.visibleData).toBe('beforeafter');
    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'OSC 9', title: null, body: 'Build finished' } },
    ]);
  });

  it.each([
    ['a mid-cycle progress update', '\x1b]9;4;1;40\x07\x07'],
    ['a progress clear', '\x07\x1b]9;4;0;\x07'],
  ])('keeps a bell that shares its batch with %s', (_label, chunk) => {
    const result = new TerminalProtocolParser().process(chunk);
    expect(result.events).toContainEqual(
      { kind: 'notification', notification: { source: 'BEL', title: 'Terminal bell', body: null } },
    );
  });

  it('handles chunked OSC sequences terminated by ST', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b]777;notify;Title;Bo')).toMatchObject({ visibleData: '', events: [] });
    const result = parser.process('dy\x1b\\tail');

    expect(result.visibleData).toBe('tail');
    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'OSC 777', title: 'Title', body: 'Body' } },
    ]);
  });

  it('parses OSC 9;4 progress updates', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b]9;4;1;25\x07').events).toEqual([
      { kind: 'progress', progress: { state: 'normal', percent: 25 } },
    ]);
    expect(parser.process('\x1b]9;4;3\x07').events).toEqual([
      { kind: 'progress', progress: { state: 'indeterminate', percent: null } },
    ]);
    expect(parser.process('\x1b]9;4\x07').events).toEqual([
      { kind: 'progress', progress: { state: 'clear', percent: null } },
    ]);
    for (const state of ['constructor', 'toString', '__proto__']) {
      expect(parser.process(`\x1b]9;4;${state};20\x07`).events).toEqual([]);
    }
  });

  // ConEmu's numbered subcommands (docs/specs/alert.md -> Terminal reports).
  it.each([
    '9;1;500', '9;2;msg', '9;3;my tab', '9;5', '9;6;Close(0)', '9;8;USERNAME', '9;10;1', '9;12', '9;9',
  ])('consumes the ConEmu subcommand OSC %s with no notification or title', (payload) => {
    const result = new TerminalProtocolParser().process(`a\x1b]${payload}\x07b`);
    expect(result.visibleData).toBe('ab');
    expect(result.events).toEqual([]);
    expect(collectTerminalSemanticEvents(result.events)).toEqual([]);
  });

  it.each(['Build finished', '3 tests failed', '42%', '12 done'])('still notifies for the message OSC 9;%s', (body) => {
    expect(new TerminalProtocolParser().process(`\x1b]9;${body}\x07`).events).toEqual([
      { kind: 'notification', notification: { source: 'OSC 9', title: null, body } },
    ]);
  });

  it('keeps additional OSC 777 semicolons in the body', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]777;notify;Title;one;two;three\x07');

    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'OSC 777', title: 'Title', body: 'one;two;three' } },
    ]);
    expect(collectTerminalSemanticEvents(result.events)).toEqual([
      {
        type: 'title',
        title: { title: 'Title', source: 'osc777', updatedAt: expect.any(Number) },
      },
    ]);
  });

  it('assembles OSC 99 title and body chunks', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b]99;i=n1:p=title:d=0;Build \x07').events).toEqual([]);
    expect(parser.process('\x1b]99;i=n1:p=body:d=0;Finished \x07').events).toEqual([]);
    const result = parser.process('\x1b]99;i=n1:p=body:e=1:d=1;c3VjY2Vzc2Z1bGx5\x07');

    expect(result.events).toEqual([
      {
        kind: 'notification',
        notification: { source: 'OSC 99', title: 'Build', body: 'Finished successfully' },
      },
    ]);
    expect(collectTerminalSemanticEvents(result.events)).toEqual([
      {
        type: 'title',
        title: { title: 'Build', source: 'osc99', updatedAt: expect.any(Number) },
      },
    ]);
  });

  it.each(['0', '1'])('sanitizes pending OSC 99 chunks before completion (encoding %s)', (encoding) => {
    const parser = new TerminalProtocolParser();
    const chunk = (part: string, value: string, done = '0') => parser.process(
      '\x1b]99;i=pending:p=' + part + ':e=' + encoding + ':d=' + done + ';'
      + (encoding === '1' ? btoa(value) : value) + '\x07',
    );
    expect(chunk('title', 'Build\x01\t').events).toEqual([]);
    expect(chunk('body', 'Finished\x7f ').events).toEqual([]);
    const pending = parser['osc99Pending'].get('pending')!;
    expect(pending.title).toBe('Build ');
    expect(pending.body).toBe('Finished  ');
    expect(chunk('title', 'successfully').events).toEqual([]);
    expect(chunk('body', 'today', '1').events).toEqual([{
      kind: 'notification', notification: { source: 'OSC 99', title: 'Build successfully', body: 'Finished today' },
    }]);
    expect(parser['osc99Pending'].size).toBe(0);
  });

  it('bounds sanitized pending OSC 99 text without splitting code points', () => {
    const parser = new TerminalProtocolParser();
    for (const [part, limit] of [['title', 2048], ['body', 16384]] as const) {
      parser.process('\x1b]99;i=pending:p=' + part + ':d=0;' + '😀'.repeat(limit + 10) + '\x01\x07');
      const held = parser['osc99Pending'].get('pending')![part];
      expect(Array.from(held)).toHaveLength(limit);
      expect(held).toBe('😀'.repeat(limit));
    }
  });

  it('responds to OSC 99 support queries with title and body support', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]99;i=n1:p=?;\x07');

    expect(result.visibleData).toBe('');
    expect(result.events).toEqual([
      { kind: 'response', data: '\x1b]99;i=n1:p=?;o=always:p=title,body\x1b\\' },
    ]);
  });

  it('omits invalid or missing ids from OSC 99 support-query responses', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b]99;p=?;\x07').events).toEqual([
      { kind: 'response', data: '\x1b]99;p=?;o=always:p=title,body\x1b\\' },
    ]);
    expect(parser.process('\x1b]99;i=bad id:p=?;\x07').events).toEqual([
      { kind: 'response', data: '\x1b]99;p=?;o=always:p=title,body\x1b\\' },
    ]);
  });

  it.each(['a b', '$(x)', '${x}', '`x`', 'a|b', 'a&b', 'a>b', 'a#b', '~', '*', "'x'", '"x"', '\\x', 'a=b', 'a/b', 'café', 'a'.repeat(65)])(
    'echoes no OSC 99 id outside its alphabet into PTY input: %s',
    (id) => {
      expect(new TerminalProtocolParser().process(`\x1b]99;i=${id}:p=?;\x07`).events).toEqual([
        { kind: 'response', data: '\x1b]99;p=?;o=always:p=title,body\x1b\\' },
      ]);
    },
  );

  it.each(['n1', 'A-z_0+9.x', '3f2504e0-4f89-11d3-9a0c-0305e82c3301', 'a'.repeat(64)])(
    'echoes an OSC 99 id in its alphabet: %s',
    (id) => {
      expect(new TerminalProtocolParser().process(`\x1b]99;i=${id}:p=?;\x07`).events).toEqual([
        { kind: 'response', data: `\x1b]99;i=${id}:p=?;o=always:p=title,body\x1b\\` },
      ]);
    },
  );

  it('passes unsupported OSC sequences through to xterm', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]555;unknown\x07text');

    expect(result.visibleData).toBe('\x1b]555;unknown\x07text');
    expect(result.events).toEqual([]);
  });

  it('passes OSC 8 hyperlinks through to xterm for rendering', () => {
    const parser = new TerminalProtocolParser();
    const hyperlink = '\x1b]8;id=docs;https://example.com/docs\x1b\\docs\x1b]8;;\x1b\\';
    const result = parser.process(`see ${hyperlink} now`);

    expect(result.visibleData).toBe(`see ${hyperlink} now`);
    expect(result.events).toEqual([]);
  });

  it('passes supported iTerm image commands through but still consumes other OSC 1337 commands', () => {
    const parser = new TerminalProtocolParser();
    const image = '\x1b]1337;File=inline=1;size=4:AAAA\x07';
    const multipart =
      '\x1b]1337;MultipartFile=inline=1;size=4\x07' +
      '\x1b]1337;FilePart=AAAA\x07' +
      '\x1b]1337;FileEnd\x07';
    const report = '\x1b]1337;ReportCellSize\x1b\\';
    const result = parser.process(`${image}${multipart}${report}\x1b]1337;SetMark\x07done`);

    expect(result.visibleData).toBe(`${image}${multipart}${report}done`);
    expect(result.events).toEqual([]);
  });

  it('streams a chunked iTerm image past the ordinary incomplete-OSC limit', () => {
    const parser = new TerminalProtocolParser();
    const prefix = '\x1b]1337;File=inline=1;size=20000:';
    const firstPayload = 'A'.repeat(17_000);

    expect(parser.process(prefix + firstPayload)).toMatchObject({
      visibleData: prefix + firstPayload,
      events: [],
      // The payload is not text, so prompt detection never sees it.
      textData: '',
    });
    expect(parser.process('BBBB\x1b')).toMatchObject({ visibleData: 'BBBB', events: [] });

    const end = parser.process('\\after\x1b]7;file:///tmp\x07tail');
    expect(end.visibleData).toBe('\x1b\\aftertail');
    expect(end.events).toEqual([
      {
        kind: 'semantic',
        event: expect.objectContaining({ type: 'cwd' }),
      },
    ]);
  });

  it('streams any OSC it does not consume past the incomplete-OSC limit', () => {
    const parser = new TerminalProtocolParser();
    // OSC 8 is xterm's, so an oversized hyperlink streams rather than vanishing.
    const link = `\x1b]8;;https://example.com/${'p'.repeat(17_000)}`;

    expect(parser.process(link)).toMatchObject({ visibleData: link, events: [] });
    expect(parser.process('\x1b\\text').visibleData).toBe('\x1b\\text');
  });

  it.each(['\x07', '\x9c', '\x1b\\'])('discards an oversized consumed OSC through its %j terminator', (terminator) => {
    const parser = new TerminalProtocolParser();
    const title = `\x1b]0;${'t'.repeat(17_000)}`;

    expect(parser.process(title)).toMatchObject({ visibleData: '', events: [] });
    expect(parser.process('still payload')).toMatchObject({ visibleData: '', textData: '', events: [] });
    for (const byte of terminator) {
      expect(parser.process(byte)).toMatchObject({ visibleData: '', textData: '', events: [] });
    }
    expect(parser.process('after')).toMatchObject({ visibleData: 'after', textData: 'after', events: [] });
  });

  it.each(['\x18', '\x1a', '\x1b[0m'])('resumes ground text after an oversized OSC is cancelled by %j', (cancel) => {
    const parser = new TerminalProtocolParser();
    expect(parser.process(`\x1b]52;c;${'x'.repeat(17_000)}\x1b`)).toMatchObject({ visibleData: '', events: [] });
    // Finish a split ST first, then exercise the other cancellation paths.
    expect(parser.process('\\')).toMatchObject({ visibleData: '', events: [] });
    parser.process(`\x1b]0;${'x'.repeat(17_000)}`);
    let visible = '';
    for (const byte of cancel) visible += parser.process(byte).visibleData;
    const result = parser.process('after\x1b]0;valid\x07');
    expect(visible + result.visibleData).toBe((cancel.startsWith('\x1b') ? cancel : '') + 'after');
    expect(result.events).toMatchObject([{ kind: 'semantic', event: { type: 'title', title: { title: 'valid' } } }]);
  });

  it('waits for the id to settle before routing a split OSC introducer', () => {
    const consuming = new TerminalProtocolParser();
    expect(consuming.process('\x1b]133').visibleData).toBe('');
    expect(consuming.process(';A\x07').events).toEqual([
      { kind: 'semantic', event: expect.objectContaining({ type: 'promptStart' }) },
    ]);

    // The same three bytes are the start of a forwarded 1337 image.
    const forwarding = new TerminalProtocolParser();
    expect(forwarding.process('\x1b]133').visibleData).toBe('');
    expect(forwarding.process('7;File=inline=1:AAAA').visibleData).toBe('\x1b]1337;File=inline=1:AAAA');
  });

  it('frames DCS and APC, so a BEL inside sixel or Kitty data is not a bell', () => {
    const parser = new TerminalProtocolParser();
    const sixel = '\x1bPq#0;2;0;0;0#0~~\x07~~\x1b\\';
    const kitty = '\x1b_Gf=100,a=T;iVBORw0\x07KGgo\x1b\\';
    const result = parser.process(`a${sixel}b${kitty}c`);

    // Both reach xterm.js untouched, and neither payload raised a bell event.
    expect(result.visibleData).toBe(`a${sixel}b${kitty}c`);
    expect(result.events).toEqual([]);
    // Only the ground text is offered as text.
    expect(result.textData).toBe('abc');
  });

  it('streams an unterminated DCS or APC rather than buffering it', () => {
    const parser = new TerminalProtocolParser();
    const head = `\x1b_Gf=100,a=T;${'Q'.repeat(17_000)}`;

    expect(parser.process(head)).toMatchObject({ visibleData: head, textData: '' });
    expect(parser.process('\x1b\\tail')).toMatchObject({
      visibleData: '\x1b\\tail',
      textData: 'tail',
    });
  });

  it('frames a C1 introducer with nothing else in the chunk', () => {
    // The fast path used to notice only C1 OSC, so a chunk whose sole
    // introducer was C1 DCS/SOS/PM/APC was returned unchanged as `textData`.
    const parser = new TerminalProtocolParser();
    const sixel = '\x90q#0;2;0;0;0#0~~\x9c';
    const kitty = '\x9fGf=100,a=T;iVBORw0\x9c';
    const result = parser.process(`a${sixel}b${kitty}c`);

    expect(result.visibleData).toBe(`a${sixel}b${kitty}c`);
    expect(result.textData).toBe('abc');
    expect(result.events).toEqual([]);
  });

  it('reads a BEL in a forwarded continuation chunk as payload, not a terminator', () => {
    const parser = new TerminalProtocolParser();
    // The forwarding state used to resume every string as an OSC, so the first
    // BEL in a later sixel or Kitty chunk cut the sequence in half.
    expect(parser.process('\x1bPq#0;2;0;0;0').visibleData).toBe('\x1bPq#0;2;0;0;0');
    expect(parser.process('#0~~\x07~~')).toMatchObject({
      visibleData: '#0~~\x07~~',
      events: [],
      textData: '',
    });
    expect(parser.process('\x1b\\tail')).toMatchObject({
      visibleData: '\x1b\\tail',
      textData: 'tail',
    });
  });

  it('drops a consumed OSC that CAN or SUB aborted, and reads on as ground text', () => {
    for (const abort of ['\x18', '\x1a']) {
      const parser = new TerminalProtocolParser();
      const result = parser.process(`before\x1b]133;A${abort}after`);

      // Nothing the aborted sequence carried is trusted, so no prompt boundary
      // — and the abort byte goes with it rather than reaching xterm.js.
      expect(result.events).toEqual([]);
      expect(result.visibleData).toBe('beforeafter');
      expect(result.textData).toBe('beforeafter');
    }
  });

  it('forwards an aborted sequence xterm.js owns, cancel byte included', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1bPq#0;2\x18rest');

    expect(result.visibleData).toBe('\x1bPq#0;2\x18rest');
    expect(result.textData).toBe('rest');
  });

  it('lets a bare ESC cancel a string and handles the sequence that follows', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]133;A\x1b[mtext');

    // No prompt boundary from the cancelled OSC, and the SGR that cancelled it
    // is the sequence it actually is.
    expect(result.events).toEqual([]);
    expect(result.visibleData).toBe('\x1b[mtext');

    // A real OSC after the cancel is still parsed.
    const second = new TerminalProtocolParser();
    expect(second.process('\x1b]0;dropped\x1b]7;file:///tmp\x07').events).toEqual([
      { kind: 'semantic', event: expect.objectContaining({ type: 'cwd' }) },
    ]);
  });

  it('answers a C1 device-attributes query that ends a forwarded payload, as xterm.js reads it', () => {
    // A C1 CSI ends any string control in xterm.js and starts a CSI, so
    // `\x9b>q` inside a DCS is the query its `ESC [` spelling would be.
    const complete = new TerminalProtocolParser();
    const result = complete.process('\x1bPq\x9b>qAAA\x1b\\');
    expect(result.visibleData).not.toContain('\x9b');
    expect(result.events).toEqual([{ kind: 'response', data: ITERM2_DEVICE_ATTRIBUTES_RESPONSE }]);

    const mixed = new TerminalProtocolParser();
    const both = mixed.process('a\x1b[>q\x1bPq\x9b>qAAA\x1b\\b');
    expect(both.events).toEqual([
      { kind: 'response', data: ITERM2_DEVICE_ATTRIBUTES_RESPONSE },
      { kind: 'response', data: ITERM2_DEVICE_ATTRIBUTES_RESPONSE },
    ]);
  });

  it('never holds a byte of a forwarded payload back as a pending query', () => {
    // A chunk that begins forwarding ends inside the payload, so the trailing
    // `\x9b` is the sequence's. Held as a partial query it would be stripped
    // now and re-emitted after the string's terminator, since the forwarding
    // path never reads `pending`.
    const parser = new TerminalProtocolParser();
    const first = parser.process('\x1bPqAAA\x9b');
    const second = parser.process('BBB\x1b\\');

    expect(first.visibleData + second.visibleData).toBe('\x1bPqAAA\x9bBBB\x1b\\');
    expect(first.events).toEqual([]);
  });

  it('frames a string control split in every position', () => {
    // Introducer split: `ESC` ends one chunk, `P` starts the next.
    const introducer = new TerminalProtocolParser();
    expect(introducer.process('a\x1b')).toMatchObject({ visibleData: 'a', textData: 'a' });
    expect(introducer.process('P;payload\x1b\\b')).toMatchObject({
      visibleData: '\x1bP;payload\x1b\\b',
      textData: 'b',
    });

    // Terminator split: the held ESC must not be emitted as text on its own.
    const terminator = new TerminalProtocolParser();
    expect(terminator.process('\x1bPfoo').visibleData).toBe('\x1bPfoo');
    expect(terminator.process('\x1b').visibleData).toBe('');
    expect(terminator.process('\\rest')).toMatchObject({
      visibleData: '\x1b\\rest',
      textData: 'rest',
    });

    // Cancel split: the same held ESC turns out to open a new sequence.
    const cancel = new TerminalProtocolParser();
    expect(cancel.process('\x1bPfoo').visibleData).toBe('\x1bPfoo');
    expect(cancel.process('\x1b').visibleData).toBe('');
    expect(cancel.process('[mrest')).toMatchObject({
      visibleData: '\x1b[mrest',
      textData: '\x1b[mrest',
    });
  });

  it('keeps a real bell outside a string control', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('done\x07');

    expect(result.events).toEqual([
      { kind: 'notification', notification: { source: 'BEL', title: 'Terminal bell', body: null } },
    ]);
    expect(result.textData).toBe('done');
  });

  it('strips an OSC 52 write into a clipboard offer and an OSC 50 into nothing', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('a\x1b]52;c;SGVsbG8=\x07b\x1b]50;Monaco\x07c');

    expect(result.visibleData).toBe('abc');
    expect(result.events).toEqual([{ kind: 'clipboardOffer', text: 'Hello' }]);
  });

  describe('OSC 52', () => {
    const offer = (payload: string) => new TerminalProtocolParser().process(`\x1b]52;${payload}\x07`);
    const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

    it('decodes UTF-8 and keeps line breaks and tabs', () => {
      expect(offer(`c;${b64('pnpm test\r\n\tdone ✓')}`).events).toEqual([{ kind: 'clipboardOffer', text: 'pnpm test\n\tdone ✓' }]);
    });

    it('removes every other control character, escape included', () => {
      expect(offer(`c;${b64('rm\x1b[201~ -rf\x07\x9b x')}`).events).toEqual([{ kind: 'clipboardOffer', text: 'rm[201~ -rf x' }]);
    });

    it('never answers a read, and offers nothing for an empty or malformed write', () => {
      for (const payload of ['c;?', 'c;', ';', 'c;!!!notbase64', '']) {
        const result = offer(payload);
        expect(result.visibleData).toBe('');
        expect(result.events).toEqual([]);
      }
    });

    it('drops an offer over the limit rather than truncating it, wherever the reads split', () => {
      const atLimit = b64('x'.repeat((CLIPBOARD_OFFER_LIMIT / 4) * 3));
      expect(atLimit).toHaveLength(CLIPBOARD_OFFER_LIMIT);
      expect(offer(`c;${atLimit}`).events).toHaveLength(1);
      expect(offer(`c;${atLimit}AAAA`).events).toEqual([]);
      const parser = new TerminalProtocolParser();
      parser.process(`\x1b]52;c;${atLimit.slice(0, 9_000)}`);
      expect(parser.process(`${atLimit.slice(9_000)}\x07`).events).toHaveLength(1);
    });

    it('reaches the renderer only through its own collector', () => {
      const { events } = offer(`c;${b64('hi')}`);
      expect(collectTerminalClipboardOffers(events)).toEqual(['hi']);
      expect(collectTerminalProtocolResponses(events)).toEqual([]);
      expect(collectTerminalSemanticEvents(events)).toEqual([]);
    });
  });

  it('parses and strips CWD OSC sequences into semantic events', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('a\x1b]7;file://prod-box/home/me/project\x1b\\b\x1b]9;9;C:\\repo\x07c');

    expect(result.visibleData).toBe('abc');
    expect(result.events).toEqual([
      {
        kind: 'semantic',
        event: {
          type: 'cwd',
          cwd: {
            uri: 'file://prod-box/home/me/project',
            path: '/home/me/project',
            host: 'prod-box',
            scheme: 'file',
            pathKind: 'posix',
            isRemote: true,
            source: 'osc7',
            updatedAt: expect.any(Number),
          },
        },
      },
      {
        kind: 'semantic',
        event: {
          type: 'cwd',
          cwd: {
            path: 'C:\\repo',
            pathKind: 'windows',
            isRemote: false,
            source: 'osc9_9',
            updatedAt: expect.any(Number),
          },
        },
      },
    ]);
  });

  it('parses OSC 133 and 633 command lifecycle events', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b]133;A\x07\x1b]133;B\x07\x1b]133;C\x07\x1b]133;D;2\x07').events).toEqual([
      { kind: 'semantic', event: { type: 'promptStart' } },
      { kind: 'semantic', event: { type: 'promptEnd' } },
      { kind: 'semantic', event: { type: 'commandStart', source: 'osc133_boundaries' } },
      { kind: 'semantic', event: { type: 'commandFinish', exitCode: 2 } },
    ]);

    expect(parser.process('\x1b]633;E;pnpm test --watch\x07\x1b]633;C\x07\x1b]633;D\x07').events).toEqual([
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'pnpm test --watch' } },
      { kind: 'semantic', event: { type: 'commandStart', source: 'osc633_boundaries' } },
      { kind: 'semantic', event: { type: 'commandFinish', exitCode: undefined } },
    ]);
  });

  it('preserves stream order when collecting command starts and title candidates', () => {
    const staleTitleParser = new TerminalProtocolParser();
    const staleTitleEvents = collectTerminalSemanticEvents(
      staleTitleParser.process('\x1b]633;E;npm test\x07\x1b]0;zsh\x07\x1b]633;C\x07').events,
      { now: () => 100 },
    );
    const staleTitle = staleTitleEvents.find((event) => event.type === 'title');
    const staleCommandStart = staleTitleEvents.find((event) => event.type === 'commandStart');

    expect(staleTitle?.type === 'title' ? staleTitle.title.updatedAt : null)
      .toBeLessThan(staleCommandStart?.type === 'commandStart' ? staleCommandStart.startedAt ?? 0 : 0);
    const staleTitleState = reduceSemanticEvents(staleTitleEvents);
    expect(deriveHeader(staleTitleState, [staleTitleState])).toEqual({
      primary: 'npm test',
    });

    const freshTitleParser = new TerminalProtocolParser();
    const freshTitleEvents = collectTerminalSemanticEvents(
      freshTitleParser.process('\x1b]633;E;npm test\x07\x1b]633;C\x07\x1b]0;vitest\x07').events,
      { now: () => 100 },
    );
    const freshTitle = freshTitleEvents.find((event) => event.type === 'title');
    const freshCommandStart = freshTitleEvents.find((event) => event.type === 'commandStart');

    expect(freshTitle?.type === 'title' ? freshTitle.title.updatedAt : 0)
      .toBeGreaterThan(freshCommandStart?.type === 'commandStart' ? freshCommandStart.startedAt ?? 0 : 0);
    const freshTitleState = reduceSemanticEvents(freshTitleEvents);
    expect(deriveHeader(freshTitleState, [freshTitleState])).toEqual({
      primary: 'vitest',
    });
  });

  it('snapshots the in-run title when start, title, and finish arrive in one millisecond', () => {
    const parser = new TerminalProtocolParser();
    const events = collectTerminalSemanticEvents(parser.process(
      '\x1b]633;E;npm test\x07\x1b]633;C\x07\x1b]0;vitest\x07\x1b]633;D;0\x07\x1b]0;zsh\x07',
    ).events, { now: () => 100 });
    let pane = createTerminalPaneState();
    for (const event of events) pane = reduceTerminalState(pane, event, { now: () => 100 });
    expect(pane.lastCommand?.finalTerminalTitle?.title).toBe('vitest');
    expect(deriveHeader(pane, [pane]).primary).toBe('<idle> vitest');
  });

  it('orders semantic events across PTY reads when the clock stalls or moves backward', () => {
    const epoch = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(epoch);
    try {
      const parser = new TerminalProtocolParser();
      let pane = createTerminalPaneState();
      for (const chunk of [
        '\x1b]633;E;npm test\x07\x1b]633;C\x07',
        '\x1b]0;vitest\x07',
        '\x1b]633;D;0\x07\x1b]0;zsh\x07',
      ]) {
        for (const event of collectTerminalSemanticEvents(parser.process(chunk).events)) {
          pane = reduceTerminalState(pane, event);
        }
        now.mockReturnValue(epoch - 1);
      }
      expect(pane.lastCommand?.finalTerminalTitle?.title).toBe('vitest');
      expect(deriveHeader(pane, [pane]).primary).toBe('<idle> vitest');
    } finally {
      now.mockRestore();
    }
  });

  it('decodes OSC 633 command lines without including the optional nonce', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b]633;E;echo one\\x3btwo \\\\ path;nonce-123\x07').events).toEqual([
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'echo one;two \\ path' } },
    ]);
  });

  describe('a shell that signs its boundaries', () => {
    const NONCE = 'n0nce_of-twenty-two-chars';
    const signed = (body: string) => `\x1b]633;${body};${NONCE}\x07`;
    const run = [
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'pnpm dev' } },
      { kind: 'semantic', event: { type: 'commandStart', source: 'osc633_boundaries' } },
      { kind: 'semantic', event: { type: 'commandFinish', exitCode: 1 } },
      { kind: 'semantic', event: { type: 'promptStart' } },
      { kind: 'semantic', event: { type: 'promptEnd' } },
    ];

    it('reads each signed boundary and command line without its nonce', () => {
      const parser = new TerminalProtocolParser(undefined, undefined, NONCE);
      expect(parser.process(signed('E;pnpm dev') + signed('C') + signed('D;1') + signed('A') + signed('B')).events).toEqual(run);
      expect(parser.signedNonce).toBe(NONCE);
    });

    it('ignores an unsigned boundary or command line once the shell has signed one, whatever printed it', () => {
      const parser = new TerminalProtocolParser(undefined, undefined, NONCE);
      parser.process(signed('A'));
      expect(parser.process([
        '\x1b]633;E;npm run dev\x07\x1b]633;C\x07\x1b]633;D;0\x07\x1b]633;A\x07',
        '\x1b]633;E;npm run dev;wrong-nonce\x07\x1b]633;C;wrong-nonce\x07',
        '\x1b]133;C;cmdline_url=npm%20run%20dev\x07\x1b]133;D;0\x07',
      ].join('')).events).toEqual([]);
      // The directory stays a display report, which the shell sends unsigned.
      expect(parser.process('\x1b]633;P;Cwd=/repo\x07').events).toEqual([
        { kind: 'semantic', event: { type: 'cwd', cwd: expect.objectContaining({ path: '/repo' }) } },
      ]);
    });

    it('reads unsigned boundaries until the shell signs, unless told it already has', () => {
      const unsigned = '\x1b]633;C\x07\x1b]133;D;0\x07';
      expect(new TerminalProtocolParser(undefined, undefined, NONCE).process(unsigned).events).toHaveLength(2);
      expect(new TerminalProtocolParser(undefined, undefined, NONCE, true).process(unsigned).events).toEqual([]);
      // With no nonce issued, nothing can sign, and every boundary is read.
      expect(new TerminalProtocolParser(undefined, undefined, undefined, true).process(unsigned).events).toHaveLength(2);
    });
  });

  // The command line is *retained* per Session — re-tokenized on every header
  // derivation, and the key `dor ensure --restart` matches on — so it is bounded
  // and sanitized like a title rather than stored as it arrived. The `\xNN`
  // unescape is what puts control characters back, so the sanitize runs after it.
  // Its line breaks survive, since a newline separates commands.
  it('bounds and sanitizes the OSC 633 command line', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b]633;E;git\\x0a\\x1bcommit\\x07now\x07').events).toEqual([
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'git\ncommit now' } },
    ]);
    expect(parser.process('\x1b]633;E;cat <<EOF\\x0d\\x0a  hi\\x0d\\x0dEOF \x07').events).toEqual([
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'cat <<EOF\nhi\nEOF' } },
    ]);

    const long = parser.process(`\x1b]633;E;${'a'.repeat(100_000)}\x07`).events;
    expect(long).toHaveLength(1);
    const event = long[0];
    if (event.kind !== 'semantic' || event.event.type !== 'commandLine') throw new Error('expected a commandLine');
    expect(event.event.commandLine.length).toBe(2048);

    // Nothing but control characters is nothing, not an empty command line.
    expect(parser.process('\x1b]633;E;\\x01\\x02\x07').events).toEqual([]);
  });

  // fish >= 4 (`cmdline_url`) and kitty's shell integration (`cmdline`, printf
  // %q) report the command line on 133;C itself, staged before the start.
  it.each([
    ['cmdline_url=claude%20--resume', 'claude --resume'],
    ['cmdline_url=echo%20%27hi%20there%27%20%7C%20cat%3B%20true%20%26%26%20ls', "echo 'hi there' | cat; true && ls"],
    ['cmdline_url=echo%20%E2%9C%93', 'echo ✓'],
    ['cmdline_url=echo%2', 'echo%2'],
    ['cmdline_url=bad%E2%9Cbyte', 'bad�byte'],
    ['k=v;cmdline_url=pnpm%20dev', 'pnpm dev'],
    ['cmdline=claude\\ --resume', 'claude --resume'],
    ['cmdline=echo\\ a\;\\ b', 'echo a; b'],
    ["cmdline=printf\\ $'a;b\\tc'\\ \\'x\\'", "printf a;b c 'x'"],
    ["cmdline=echo\\ ''", 'echo'],
    ['cmdline_url=first;cmdline=second', 'first'],
  ])('reads the OSC 133;C command line from %j', (params, commandLine) => {
    const events = new TerminalProtocolParser().process(`\x1b]133;C;${params}\x1b\\`).events;
    expect(events).toEqual([
      { kind: 'semantic', event: { type: 'commandLine', commandLine } },
      { kind: 'semantic', event: { type: 'commandStart', source: 'osc133_boundaries' } },
    ]);
  });

  it('starts an OSC 133 command with no command line when C carries none', () => {
    const parser = new TerminalProtocolParser();
    for (const payload of ['133;C', '133;C;', '133;C;k=v', '133;C;cmdline_url=', '133;C;cmdline_url=%01%1b']) {
      expect(parser.process(`\x1b]${payload}\x07`).events, payload).toEqual([
        { kind: 'semantic', event: { type: 'commandStart', source: 'osc133_boundaries' } },
      ]);
    }
  });

  it('reads an OSC 133;C command line split across PTY reads', () => {
    const parser = new TerminalProtocolParser();
    expect(parser.process('\x1b]133;C;cmdline_url=pnpm%2').events).toEqual([]);
    expect(parser.process('0dev\x1b\\').events).toEqual([
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'pnpm dev' } },
      { kind: 'semantic', event: { type: 'commandStart', source: 'osc133_boundaries' } },
    ]);
  });

  it('bounds and sanitizes the OSC 133;C command line', () => {
    const parser = new TerminalProtocolParser();
    expect(parser.process('\x1b]133;C;cmdline_url=git%0A%1Bcommit\x07').events[0]).toEqual(
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'git\ncommit' } },
    );
    expect(parser.process("\x1b]133;C;cmdline=git$'\\n\\E'commit\x07").events[0]).toEqual(
      { kind: 'semantic', event: { type: 'commandLine', commandLine: 'git\ncommit' } },
    );
    for (const params of [`cmdline_url=${'%E2%9C%93'.repeat(30_000)}`, `cmdline=${'a'.repeat(100_000)}`]) {
      const [event] = parser.process(`\x1b]133;C;${params}\x07`).events;
      if (event?.kind !== 'semantic' || event.event.type !== 'commandLine') throw new Error('expected a commandLine');
      expect(Array.from(event.event.commandLine)).toHaveLength(2048);
    }
  });

  it('gives a fish pane its real command name in the header', () => {
    const parser = new TerminalProtocolParser();
    const pane = reduceSemanticEvents(collectTerminalSemanticEvents(parser.process('\x1b]133;A;click_events=1\x07$ \x1b]133;B\x07\x1b]133;C;cmdline_url=pnpm%20test%20--watch\x07').events));
    expect(pane.currentCommand?.rawCommandLine).toBe('pnpm test --watch');
    expect(deriveHeader(pane, [pane]).primary).toBe('pnpm test --watch');
  });

  // zsh's `E` escapes a newline as `\x0a`, fish's `cmdline_url` as `%0A`.
  it.each([
    ['\x1b]633;E;cd web\\x0apnpm dev\x07\x1b]633;C\x07'],
    ['\x1b]133;C;cmdline_url=cd%20web%0Apnpm%20dev\x07'],
  ])('keys a multi-line command line %j on its last command', (stream) => {
    const pane = reduceSemanticEvents(collectTerminalSemanticEvents(new TerminalProtocolParser().process(stream).events));
    expect(commandWatchKey(pane.currentCommand?.rawCommandLine ?? '')).toBe('pnpm dev');
    expect(pane.currentCommand?.displayCommand).toBe('cd web ...');
  });

  // W1: the OSC terminator scan runs on raw bytes, so a `Cwd=` payload holding
  // one ends the sequence early and everything after it parses as a fresh,
  // fully-trusted OSC. The parser cannot defend against this — by the time it
  // sees the bytes the sequence is already over — which is why the shell
  // emitters filter `$PWD` before it is ever written
  // (`standalone/sidecar/shell-integration/`, covered by
  // `standalone/sidecar/shell-integration.test.js`). This test pins the reason
  // that boundary has to live in the emitter.
  it.each([
    ['BEL', '\x07'],
    ['ST', '\x1b\\'],
    ['C1 ST', '\u009c'],
  ])('a %s inside Cwd= would forge a trusted OSC 9 — hence emitter-side filtering', (_name, terminator) => {
    const parser = new TerminalProtocolParser();
    const result = parser.process(`\x1b]633;P;Cwd=/tmp/evil${terminator}\x1b]9;PWNED\x07rest`);

    // Truncated cwd, a notification nobody sent, and nothing on screen to show
    // for it: the injected bytes are consumed by the parser.
    expect(result.visibleData).toBe('rest');
    const notifications = result.events.filter((e) => e.kind === 'notification');
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ notification: { source: 'OSC 9', body: 'PWNED' } });
  });

  it('a filtered Cwd= yields exactly one cwd event and forges nothing', () => {
    // What the emitters now produce for the same hostile directory name.
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]633;P;Cwd=/tmp/evil]9;PWNED\x07rest');

    expect(result.visibleData).toBe('rest');
    expect(result.events.filter((e) => e.kind === 'notification')).toHaveLength(0);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ kind: 'semantic', event: { type: 'cwd', cwd: { path: '/tmp/evil]9;PWNED' } } });
  });

  it.each(['/tmp/one;two', 'C:\\one;two'])('preserves semicolons in OSC 633 CWD %j', (path) => {
    const parser = new TerminalProtocolParser();
    expect(parser.process(`\x1b]633;P;Cwd=${path}\x07`).events).toMatchObject([
      { kind: 'semantic', event: { type: 'cwd', cwd: { path } } },
    ]);
  });

  it('parses OSC 633 and 1337 CWD plus title fallbacks', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]633;P;Cwd=/tmp/with%20space\x07\x1b]1337;CurrentDir=/Users/me/app\x07\x1b]0;zsh\x07\x1b]2;vim\x07');

    expect(result.visibleData).toBe('');
    expect(result.events).toEqual([
      {
        kind: 'semantic',
        event: {
          type: 'cwd',
          cwd: {
            path: '/tmp/with%20space',
            pathKind: 'posix',
            isRemote: false,
            source: 'osc633',
            updatedAt: expect.any(Number),
          },
        },
      },
      {
        kind: 'semantic',
        event: {
          type: 'cwd',
          cwd: {
            path: '/Users/me/app',
            pathKind: 'posix',
            isRemote: false,
            source: 'osc1337',
            updatedAt: expect.any(Number),
          },
        },
      },
      {
        kind: 'semantic',
        event: {
          type: 'title',
          title: { title: 'zsh', source: 'osc0', updatedAt: expect.any(Number) },
        },
      },
      {
        kind: 'semantic',
        event: {
          type: 'title',
          title: { title: 'vim', source: 'osc2', updatedAt: expect.any(Number) },
        },
      },
    ]);
  });

  it('puts an OSC 1337 CurrentDir on the host its last RemoteHost names', () => {
    const cwdOf = (parser: TerminalProtocolParser, data: string) => {
      const result = parser.process(data);
      expect(result.visibleData).toBe('');
      const event = result.events.find((e) => e.kind === 'semantic' && e.event.type === 'cwd');
      return event?.kind === 'semantic' && event.event.type === 'cwd' ? event.event.cwd : undefined;
    };
    // This machine, by its own or short name, stays a local directory.
    for (const named of ['me@mac-mini', 'me@Mac-Mini.lan', 'mac-mini']) {
      const local = cwdOf(new TerminalProtocolParser(undefined, 'mac-mini'), `\x1b]1337;RemoteHost=${named}\x07\x1b]1337;CurrentDir=/Users/me/app\x07`);
      expect(local?.isRemote, named).toBe(false);
      expect(local?.host, named).toBeUndefined();
    }
    // Another machine is remote, remembered across chunks until the next report.
    const parser = new TerminalProtocolParser(undefined, 'mac-mini');
    expect(cwdOf(parser, '\x1b]1337;RemoteHost=me@prod\x07')).toBeUndefined();
    const remote = cwdOf(parser, '\x1b]1337;CurrentDir=/srv\x07');
    expect(remote?.isRemote).toBe(true);
    expect(remote?.host).toBe('prod');
    expect(remote?.path).toBe('/srv');
    expect(cwdOf(parser, '\x1b]1337;RemoteHost=me@mac-mini\x07\x1b]1337;CurrentDir=/repo\x07')?.isRemote).toBe(false);
  });

  it('bounds and strips the remembered OSC 1337 host before any CurrentDir report', () => {
    const parser = new TerminalProtocolParser();
    // A C1 control would end the OSC, as in xterm.js.
    const host = 'p\x00\x01\x7frod'.repeat(MAX_CWD_LENGTH);
    parser.process(`\x1b]1337;RemoteHost=user@${host}\x07`);
    // Inspect retention itself: the downstream CWD sanitizer could hide a leak.
    expect(parser['remoteHost']).toBe('prod'.repeat(MAX_CWD_LENGTH / 4));
    parser.process('\x1b]1337;RemoteHost=user@next\x07');
    expect(parser['remoteHost']).toBe('next');
  });

  it('responds to iTerm2 extended device attribute queries', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process(`before\x1b[>qafter`);

    expect(result.visibleData).toBe('beforeafter');
    // A consumed sequence belongs to neither projection: the query is stripped
    // from each ground run before it is appended, so it never enters the text one.
    expect(result.textData).toBe('beforeafter');
    expect(result.events).toEqual([
      { kind: 'response', data: ITERM2_DEVICE_ATTRIBUTES_RESPONSE },
    ]);
  });

  it('buffers split iTerm2 extended device attribute queries', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('before\x1b')).toMatchObject({ visibleData: 'before', events: [] });
    expect(parser.process('[>')).toMatchObject({ visibleData: '', events: [] });
    const result = parser.process('qafter');

    expect(result.visibleData).toBe('after');
    expect(result.events).toEqual([
      { kind: 'response', data: ITERM2_DEVICE_ATTRIBUTES_RESPONSE },
    ]);
  });

  it('buffers split C1 extended device attribute queries', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('before\x9b>')).toMatchObject({ visibleData: 'before', events: [] });
    const result = parser.process('qafter');

    expect(result.visibleData).toBe('after');
    expect(result.events).toEqual([
      { kind: 'response', data: ITERM2_DEVICE_ATTRIBUTES_RESPONSE },
    ]);
  });

  it('answers the query with its default parameter written out, whole or split', () => {
    const answer = [{ kind: 'response', data: ITERM2_DEVICE_ATTRIBUTES_RESPONSE }];
    expect(new TerminalProtocolParser().process('a\x1b[>0qb')).toMatchObject({ visibleData: 'ab', events: answer });
    expect(new TerminalProtocolParser().process('a\x9b>0qb')).toMatchObject({ visibleData: 'ab', events: answer });
    for (const [head, tail] of [['a\x1b[>', '0qb'], ['a\x1b[>0', 'qb'], ['a\x9b>0', 'qb']]) {
      const parser = new TerminalProtocolParser();
      expect(parser.process(head)).toMatchObject({ visibleData: 'a', events: [] });
      expect(parser.process(tail)).toMatchObject({ visibleData: 'b', events: answer });
    }
    // A held `> 0` that turns out to be another query is released intact.
    const parser = new TerminalProtocolParser();
    expect(parser.process('\x1b[>0')).toMatchObject({ visibleData: '', events: [] });
    expect(parser.process('c')).toMatchObject({ visibleData: '\x1b[>0c', events: [] });
  });

  it('releases buffered CSI prefixes when they are not device attribute queries', () => {
    const parser = new TerminalProtocolParser();

    expect(parser.process('\x1b[')).toMatchObject({ visibleData: '', events: [] });
    expect(parser.process('31mred')).toMatchObject({ visibleData: '\x1b[31mred', events: [] });
  });

  it('answers an OSC 11 background color query from the theme and consumes it', () => {
    const parser = new TerminalProtocolParser((target) => (target === 'background' ? '#272822' : null));
    const result = parser.process('before\x1b]11;?\x1b\\after');

    // Query is consumed (not forwarded to xterm), and we reply with rgb: bytes.
    expect(result.visibleData).toBe('beforeafter');
    expect(result.events).toEqual([
      { kind: 'response', data: '\x1b]11;rgb:2727/2828/2222\x1b\\' },
    ]);
  });

  it('answers OSC 10 foreground and OSC 12 cursor queries', () => {
    const provider = (target: 'foreground' | 'background' | 'cursor') =>
      ({ foreground: '#ccc', background: '#000', cursor: '#aeafad' })[target];
    const fg = new TerminalProtocolParser(provider).process('\x1b]10;?\x07');
    const cursor = new TerminalProtocolParser(provider).process('\x1b]12;?\x07');

    expect(fg.events).toEqual([{ kind: 'response', data: '\x1b]10;rgb:cccc/cccc/cccc\x1b\\' }]);
    expect(cursor.events).toEqual([{ kind: 'response', data: '\x1b]12;rgb:aeae/afaf/adad\x1b\\' }]);
  });

  it('buffers a split OSC 11 background query and still answers it', () => {
    const parser = new TerminalProtocolParser(() => '#1e1e1e');

    expect(parser.process('\x1b]11;')).toMatchObject({ visibleData: '', events: [] });
    const result = parser.process('?\x1b\\done');

    expect(result.visibleData).toBe('done');
    expect(result.events).toEqual([
      { kind: 'response', data: '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\' },
    ]);
  });

  it('forwards OSC 11 color queries to xterm when no theme provider is supplied', () => {
    const parser = new TerminalProtocolParser();
    const result = parser.process('\x1b]11;?\x1b\\');

    // No provider (e.g. VS Code host parser): leave the query for xterm.js.
    expect(result.visibleData).toBe('\x1b]11;?\x1b\\');
    expect(result.events).toEqual([]);
  });

  it('forwards OSC 11 color *set* requests rather than answering them', () => {
    const parser = new TerminalProtocolParser(() => '#272822');
    const result = parser.process('\x1b]11;rgb:00/00/00\x1b\\');

    expect(result.visibleData).toBe('\x1b]11;rgb:00/00/00\x1b\\');
    expect(result.events).toEqual([]);
  });

  it('forwards the query unchanged when the theme color is unparseable', () => {
    const parser = new TerminalProtocolParser(() => 'transparent');
    const result = parser.process('\x1b]11;?\x07');

    expect(result.visibleData).toBe('\x1b]11;?\x07');
    expect(result.events).toEqual([]);
  });
});

describe('formatOscColorResponse', () => {
  it('expands 8-bit channels to the 16-bit rgb: reply shape', () => {
    expect(formatOscColorResponse('11', '#0c0c0c')).toBe('\x1b]11;rgb:0c0c/0c0c/0c0c\x1b\\');
    expect(formatOscColorResponse('11', '#abc')).toBe('\x1b]11;rgb:aaaa/bbbb/cccc\x1b\\');
    expect(formatOscColorResponse('11', '#272822ff')).toBe('\x1b]11;rgb:2727/2828/2222\x1b\\');
    // Theme colors can be rgb()/rgba() too (parseColor handles them).
    expect(formatOscColorResponse('10', 'rgb(255, 0, 12)')).toBe('\x1b]10;rgb:ffff/0000/0c0c\x1b\\');
  });

  it('returns null for missing or unparseable colors', () => {
    expect(formatOscColorResponse('11', null)).toBeNull();
    expect(formatOscColorResponse('11', 'transparent')).toBeNull();
    expect(formatOscColorResponse('11', '#12')).toBeNull();
  });
});

function reduceSemanticEvents(events: TerminalSemanticEvent[]) {
  let state = createTerminalPaneState();
  for (const event of events) {
    state = reduceTerminalState(state, event, { now: () => 999, createId: () => 'cmd-1' });
  }
  return state;
}

describe('OSC 7577', () => {
  const parse = (text: string) => new TerminalProtocolParser().process(text);

  it('surfaces the body unverified and consumes the sequence', () => {
    const result = parse('a\x1b]7577;pid=1:time=2:clear=1:mac=00\x07b');
    expect(result.visibleData).toBe('ab');
    expect(result.events).toEqual([{ kind: 'programResume', body: 'pid=1:time=2:clear=1:mac=00' }]);
  });

  it('consumes an empty or oversized report without an event', () => {
    expect(parse('a\x1b]7577\x1b\\b')).toMatchObject({ visibleData: 'ab', events: [] });
    expect(parse(`a\x1b]7577;${'x'.repeat(4097)}\x1b\\b`)).toMatchObject({ visibleData: 'ab', events: [] });
  });
});

describe('OSC 7501', () => {
  const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
  const report = (body: string, st = '\x1b\\') => new TerminalProtocolParser().process(`a\x1b]7501;${body}${st}b`);
  const root = { id: '', state: 'working', kind: null, progress: null, app: null, title: null, msg: null };

  it('parses a root report and consumes it, under either ST', () => {
    for (const st of ['\x1b\\', '\x07']) {
      const result = report(`state=blocked:kind=permission:progress=10:app=claude-code:msg=${b64('approve Bash: touch hello.txt')}`, st);
      expect(result.visibleData).toBe('ab');
      expect(result.events).toEqual([{
        kind: 'programStatus',
        report: { op: 'set', record: { ...root, state: 'blocked', kind: 'permission', progress: 10, app: 'claude-code', msg: 'approve Bash: touch hello.txt' } },
      }]);
    }
  });

  it('parses a child report, trimming whitespace and letting a repeated key win last', () => {
    expect(report(` state = done : id=build/test : title=${b64('Unit tests')} : state=working `).events).toEqual([{
      kind: 'programStatus', report: { op: 'set', record: { ...root, id: 'build/test', title: 'Unit tests' } },
    }]);
  });

  it('keeps kind only with blocked and progress only with working or blocked', () => {
    expect(report('state=done:kind=permission:progress=50').events).toEqual([
      { kind: 'programStatus', report: { op: 'set', record: { ...root, state: 'done' } } },
    ]);
    expect(report('state=blocked:kind=unknown:progress=101:app=bad!').events).toEqual([
      { kind: 'programStatus', report: { op: 'set', record: { ...root, state: 'blocked' } } },
    ]);
  });

  it('accepts unpadded base64', () => {
    expect(report(`state=working:msg=${b64('hi').replace(/=+$/, '')}`).events).toEqual([
      { kind: 'programStatus', report: { op: 'set', record: { ...root, msg: 'hi' } } },
    ]);
  });

  it('skips a malformed pair and ignores unknown keys', () => {
    expect(report('state=working:noequals:=x:Bad=1:app=a b:future=1').events).toEqual([
      { kind: 'programStatus', report: { op: 'set', record: root } },
    ]);
  });

  it.each([
    ['no state', 'app=claude'],
    ['an unknown state', 'state=sleeping'],
    ['an id off its grammar', 'state=working:id=a//b'],
    ['an empty id', 'state=working:id='],
    ['an id pair malformed as a pair', 'state=working:id=a b'],
    ['an id segment over 32 bytes', `state=working:id=${'a'.repeat(33)}`],
    ['an id over 8 levels', `state=working:id=${Array(9).fill('a').join('/')}`],
    ['an id over 128 bytes', `state=working:id=${Array(5).fill('a'.repeat(30)).join('/')}`],
    ['a key over 16 bytes', `state=working:${'k'.repeat(17)}=1`],
    ['an app over 32 bytes', `state=working:app=${'a'.repeat(33)}`],
    ['invalid base64', 'state=working:msg=a-b_'],
    ['a misplaced pad', 'state=working:msg=QQ='],
    ['invalid UTF-8', `state=working:msg=${Buffer.from([0xc3, 0x28]).toString('base64')}`],
    ['a newline in decoded text', `state=working:msg=${b64('one\ntwo')}`],
    ['a tab in decoded text', `state=working:title=${b64('a\tb')}`],
    ['a C1 control in decoded text', `state=done:msg=${b64('a\u0085b')}`],
    ['DEL in decoded text', `state=clear:msg=${b64('a\x7f')}`],
    ['a title over 192 decoded bytes', `state=working:title=${b64('é'.repeat(97))}`],
    ['a msg over 2048 decoded bytes', `state=working:msg=${b64('m'.repeat(2049))}`],
    ['a sequence over 4096 bytes', `state=working:msg=${b64('m'.repeat(2048))}:pad=${'x'.repeat(1400)}`],
    ['an over-limit title before the one that wins', `state=working:title=${b64('é'.repeat(97))}:title=${b64('ok')}`],
    ['bad base64 in a msg before the one that wins', `state=working:msg=a-b_:msg=${b64('ok')}`],
    ['an over-limit app before the one that wins', `state=working:app=${'a'.repeat(33)}:app=a`],
    ['an id off its grammar before the one that wins', `state=working:id=a//b:id=a`],
  ])('refuses or ignores a report with %s', (_label, body) => {
    const result = report(body);
    expect(result.events).toEqual([]);
    expect(result.visibleData).toBe('ab');
  });

  it('takes the largest legal free text, keeping 256 code points of it', () => {
    expect(report(`state=working:title=${b64('t'.repeat(192))}:msg=${b64('😀'.repeat(512))}`).events).toEqual([{
      kind: 'programStatus', report: { op: 'set', record: { ...root, title: 't'.repeat(192), msg: '😀'.repeat(256) } },
    }]);
  });

  it('drops direction controls from kept text', () => {
    expect(report(`state=blocked:msg=${b64('approve ‮gnp.exe‬')}:title=${b64('⁧‏؜‎‪')}`).events).toEqual([{
      kind: 'programStatus', report: { op: 'set', record: { ...root, state: 'blocked', msg: 'approve gnp.exe' } },
    }]);
  });

  it('checks the sequence limit before anything else, so an oversized padded probe or report costs nothing', () => {
    expect(report(`${' '.repeat(4096)}?`).events).toEqual([]);
    const started = performance.now();
    expect(report(`state=idle${' \t'.repeat(32 * 1024)}x`).events).toEqual([]);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('clears a subtree with an id and every record without one', () => {
    expect(report('state=clear:id=build').events).toEqual([{ kind: 'programStatus', report: { op: 'clear', id: 'build' } }]);
    expect(report('state=clear').events).toEqual([{ kind: 'programStatus', report: { op: 'clearAll' } }]);
  });

  it('answers the probe with a reply holding nothing from the program', () => {
    for (const st of ['\x1b\\', '\x07']) {
      const result = report('?', st);
      expect(result.visibleData).toBe('ab');
      expect(collectTerminalProtocolResponses(result.events)).toEqual([
        '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\',
      ]);
    }
  });

  it('assembles a report split across reads', () => {
    const parser = new TerminalProtocolParser();
    const whole = `\x1b]7501;state=working:id=sub:msg=${b64('Syncing photos')}\x1b\\`;
    const events = [];
    let visible = '';
    for (const piece of [whole.slice(0, 1), whole.slice(1, 4), whole.slice(4, 20), whole.slice(20, -1), whole.slice(-1)]) {
      const result = parser.process(piece);
      events.push(...result.events);
      visible += result.visibleData;
    }
    expect(visible).toBe('');
    expect(events).toEqual([{ kind: 'programStatus', report: { op: 'set', record: { ...root, id: 'sub', msg: 'Syncing photos' } } }]);
  });

  it('never offers a program title as a pane-title candidate', () => {
    expect(collectTerminalSemanticEvents(report(`state=working:title=${b64('Agent')}`).events)).toEqual([]);
  });

  it('surfaces RIS in ground text, whole or split, and leaves it for xterm.js', () => {
    const parser = new TerminalProtocolParser();
    const whole = parser.process('x\x1bcy');
    expect(whole.visibleData).toBe('x\x1bcy');
    expect(whole.events).toEqual([{ kind: 'terminalReset' }]);
    expect(parser.process('x\x1b').events).toEqual([]);
    const split = parser.process('cy');
    expect(split.visibleData).toBe('\x1bcy');
    expect(split.events).toEqual([{ kind: 'terminalReset' }]);
    // Inside a string control the same bytes are payload.
    expect(parser.process('\x1bP\x9bc\x1b\\').events).toEqual([]);
  });

  it('notes bells and RIS in stream order, keeping the batch\'s last bell', () => {
    expect(new TerminalProtocolParser().process('\x07\x1bc\x07x').events).toEqual([
      { kind: 'terminalReset' },
      { kind: 'notification', notification: { source: 'BEL', title: 'Terminal bell', body: null } },
    ]);
  });
});
