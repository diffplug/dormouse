// Both local hosts retain raw output for recovery marks and workspace transfers.
// Only a new terminal resuming a live PTY also needs the input modes in force
// immediately BEFORE that output. Folding only what we evict means a push still
// in the buffer plays exactly once, even when its matching pop arrives much later.
class ReplayBuffer {
  chunks = [];
  chars = 0;
  received = 0;
  #modes = new ReplayModes();

  constructor(limit) {
    this.limit = limit;
  }

  append(data) {
    if (!data) return;
    this.chunks.push(data);
    this.chars += data.length;
    this.received += data.length;
    while (this.chars > this.limit) {
      const head = this.chunks[0];
      let cut = Math.min(head.length, this.chars - this.limit);
      // A lone low surrogate would cost the whole replay line at the Rust JSON parser.
      if (cut < head.length && /[\uDC00-\uDFFF]/.test(head[cut])) cut++;
      this.#modes.consume(head.slice(0, cut));
      this.chars -= cut;
      if (cut === head.length) this.chunks.shift();
      else this.chunks[0] = head.slice(cut);
    }
  }

  replay(alive) {
    const tail = this.chunks.join('');
    return alive ? this.#modes.prefix(tail) + tail : tail;
  }
}

// ESC and C1 CSI cancel even an open string control. Only match an explicit
// introducer, never a bare "[...". Ignore queries and keep no payload or history.
const MODE = /\x1b[c=>]|(?:\x1b\[|\x9b)(?:!p|\?([\d;]+)([hl])|([<=>])([\d;]*)u)/g;
// The eviction boundary can land anywhere in a control. Cap even an unterminated
// parameter list. A cut through an ordinary SGR or a query needs no history.
const MAX_PARTIAL = 132;
const PARTIAL = /\x1b$|(?:\x1b\[|\x9b)(?:!|[?<=>][\d;]*)?$/;
const CSI = '\x1b[';
const ENTER_ALT = CSI + '?1049h';
const LEAVE_ALT = CSI + '?1049l';
const setFlags = flags => CSI + '=' + flags + 'u';
const MOUSE = [9, 1000, 1002, 1003];
const ENCODING = [1006, 1016];
const INPUT = [1, 66, 1004, 2004, 2031, 9001];

class ReplayModes {
  pending = '';
  enabled = new Set();
  mouse = 0;
  encoding = 0;
  alternate = false;
  entryFlags = 0;
  main = [0];
  alt = [0];

  consume(chunk) {
    if (!this.pending && !/[\x1b\x9b]/.test(chunk)) return;
    const text = this.pending + chunk;
    this.pending = PARTIAL.exec(text.slice(-MAX_PARTIAL))?.[0] ?? '';
    MODE.lastIndex = 0;
    let match;
    while ((match = MODE.exec(text))) {
      const [sequence, modes, action, op, params] = match;
      if (op) {
        this.keyboard(op, params);
      } else if (modes) {
        for (const mode of modes.split(';', 32)) this.privateMode(Number(mode), action === 'h');
      } else if (sequence === '\x1b=' || sequence === '\x1b>') {
        this.privateMode(66, sequence === '\x1b=');
      } else {
        // DECSTR leaves the screen and mouse state alone. RIS resets both.
        this.main = [0];
        this.alt = [0];
        this.entryFlags = 0;
        this.enabled.clear();
        if (sequence === '\x1bc') {
          this.alternate = false;
          this.mouse = this.encoding = 0;
        }
      }
    }
  }

  privateMode(mode, on) {
    if (mode === 47 || mode === 1047 || mode === 1049) {
      const target = on ? this.alt : this.main;
      // xterm swaps flags even on a redundant screen request. It saves the
      // current flags for the opposite screen and reloads those from entry.
      if (on === this.alternate) {
        const other = on ? this.main : this.alt;
        other[other.length - 1] = target.at(-1);
        target[target.length - 1] = this.entryFlags;
      } else {
        this.entryFlags = target.at(-1);
        this.alternate = on;
      }
    } else if (MOUSE.includes(mode)) this.mouse = on ? mode : 0;
    else if (ENCODING.includes(mode)) this.encoding = on ? mode : 0;
    else if (INPUT.includes(mode)) {
      // The Windows arbiter disables win32-input-mode during a kitty push.
      if (mode === 9001 && (this.main.length > 1 || this.alt.length > 1)) return;
      if (on) this.enabled.add(mode);
      else this.enabled.delete(mode);
    }
  }

  // Base flags followed by the flags of each outstanding push. Mirror xterm's
  // 16-entry limit per screen and its reset to zero on the last pop.
  keyboard(op, params) {
    const stack = this.alternate ? this.alt : this.main;
    const [value, how] = params.split(';', 2).map(n => Math.min(Number(n), 0x7fffffff));
    if (op === '<') {
      stack.length = Math.max(1, stack.length - (value || 1));
      if (stack.length === 1) stack[0] = 0;
    } else if (op === '>') {
      if (stack.length === 17) stack.splice(1, 1);
      stack.push(value);
    } else {
      const top = stack.length - 1;
      if (how === 2) stack[top] |= value;
      else if (how === 3) stack[top] &= ~value;
      else if (!how || how === 1) stack[top] = value;
    }
  }

  prefix(tail) {
    let data = '';
    for (const mode of [...this.enabled, this.mouse, this.encoding]) {
      if (mode) data += CSI + '?' + mode + 'h';
    }
    const main = keyboardReplay(this.main);
    const alt = keyboardReplay(this.alt);
    // Restore the saved flags before rebuilding the active screen's stack.
    // All screen switches precede the retained text, so none can erase it.
    if (this.alternate) {
      data += main;
      if (this.entryFlags) data += ENTER_ALT + setFlags(this.entryFlags) + LEAVE_ALT;
      data += ENTER_ALT + alt;
      if (this.entryFlags && !alt) data += setFlags(0);
    } else {
      if (this.entryFlags || alt) data += setFlags(this.entryFlags) + ENTER_ALT + alt + LEAVE_ALT + setFlags(0);
      data += main;
    }
    // Rejoin a split mode only. A lone ESC must not introduce an unrelated
    // string control or query that would otherwise be outside the replay.
    if (this.pending) {
      MODE.lastIndex = 0;
      if (MODE.exec(this.pending + tail.slice(0, MAX_PARTIAL))?.index === 0) data += this.pending;
    }
    return data;
  }
}

function keyboardReplay(stack) {
  if (stack.length === 1) return stack[0] ? setFlags(stack[0]) : '';
  return stack.slice(1).map(flags => CSI + '>' + flags + 'u').join('');
}

module.exports = { ReplayBuffer };
