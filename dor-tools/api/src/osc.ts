/**
 * OSC 367 — the Dor Tool announcement (`docs/specs/dor-tool.md` -> OSC 367).
 * `DOR` on a phone keypad; registered in `docs/specs/terminal-escapes.md`.
 * A Tool writes these sequences to its terminal; its host parses them.
 *
 * **The announcement never mints a tool.** `port` selects among the ports the
 * scan already sees; an announced port that nothing bound frames nothing.
 *
 * Verb-multiplexed like OSC 633, so the contract can grow without burning
 * registry numbers. The payload is untrusted process output that reaches UI, so
 * it is sanitized and size-capped like OSC 9/99/777 (`docs/specs/alert.md`).
 */

import { isRecord, sanitizeText } from './sanitize.js';

/** Cap, in UTF-8 bytes, on the whole payload before parsing. A tool's
 *  announcement is a handful of fields; anything larger is a mistake or an
 *  attack, and JSON.parse on unbounded terminal output is not something to offer. */
export const TOOL_PAYLOAD_LIMIT = 4096;
/** Cap, in UTF-8 bytes, on `serve`'s `path` and `save` and `open`'s `path` and `fragment`. */
const FIELD_LIMIT = 2048;
// Display text, bounded in characters for what the host shows; every wire limit counts bytes.
const NAME_LIMIT = 200;
const KEY_ELEMENT_LIMIT = 512;
const KEY_ELEMENTS_LIMIT = 8;

const encoder = new TextEncoder();
/** Whether `value` fits `limit` UTF-8 bytes; one past `limit` UTF-16 units
 *  cannot, so it is never encoded. */
function withinBytes(value: string, limit: number): boolean {
  return value.length <= limit && encoder.encode(value).length <= limit;
}

export type ToolAnnounce = {
  /** Which of the tool's ports to frame. Null when unstated. */
  port: number | null;
  /** Same-origin path/query for the discovered port; never an authority. */
  path?: string;
  /** Same-origin path/query on the same port where the host POSTs a save
   *  request (`toolSaveReply`); never an authority. */
  save?: string;
  /** Reserved announced-name title candidate; currently retained but inert. */
  name: string | null;
  /** Re-key request. Never dedupes — a runtime re-key only re-labels its own
   *  Surface, because a late collision between two Surfaces that both hold work
   *  cannot be resolved by killing either. */
  key: string[] | null;
  /** The run is safe to stop: its args alone restart it correctly, and on
   *  the graceful-stop signal it may emit a `dehydrate` payload for fidelity
   *  (`docs/specs/dor-tool.md` -> Reaping). */
  dehydrate: boolean;
};

function sanitize(value: unknown, limit: number): string | null {
  return typeof value === 'string' ? sanitizeText(value, limit) : null;
}

function readPort(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return value >= 1 && value <= 65535 ? value : null;
}

function readKey(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > KEY_ELEMENTS_LIMIT) return null;
  const elements: string[] = [];
  for (const element of value) {
    const cleaned = sanitize(element, KEY_ELEMENT_LIMIT);
    if (cleaned === null) return null;
    elements.push(cleaned);
  }
  return elements;
}

/**
 * Split `<verb>;<json>` for one OSC 367 verb and parse its object payload.
 * Returns null for another verb, an oversized or malformed payload, or a
 * non-object — never throws, because this runs on arbitrary process output.
 */
function parseToolPayload(content: string, verb: string): Record<string, unknown> | null {
  if (!content.startsWith(`${verb};`)) return null;
  const raw = content.slice(verb.length + 1);
  if (raw.length === 0 || !withinBytes(raw, TOOL_PAYLOAD_LIMIT)) return null;
  try {
    const payload: unknown = JSON.parse(raw);
    return isRecord(payload) ? payload : null;
  } catch {
    return null;
  }
}

/** Parse a `serve` announcement; `content` is everything after `367;`. */
export function parseToolAnnounce(content: string): ToolAnnounce | null {
  const record = parseToolPayload(content, 'serve');
  if (!record || record.v !== 1) return null;
  const announce: ToolAnnounce = {
    port: readPort(record.port),
    ...(validToolServePath(record.path) ? { path: record.path } : {}),
    ...(validToolServePath(record.save) ? { save: record.save } : {}),
    name: sanitize(record.name, NAME_LIMIT),
    key: readKey(record.key),
    dehydrate: record.dehydrate === true,
  };
  // An announcement that says nothing actionable is not an announcement. A
  // stated `dehydrate`, either value, is actionable alone: a terminal-only
  // Tool has no port, and `false` is how it withdraws.
  if (announce.port === null && announce.name === null && announce.key === null && typeof record.dehydrate !== 'boolean') return null;
  return announce;
}

/** Reject authority changes rather than trying to repair process output, and
 *  a query naming `REHYDRATE_PARAM`, the host's own on the first load. */
export function validToolServePath(value: unknown): value is string {
  return typeof value === 'string' && withinBytes(value, FIELD_LIMIT) && value.startsWith('/')
    && !value.startsWith('//') && !/[\\\u0000-\u0020\u007f-\u009f]/.test(value)
    && !new URLSearchParams(value.split('#', 1)[0].split('?').slice(1).join('?')).has(REHYDRATE_PARAM);
}

export interface ToolState { dirty: boolean }

/** Parse a `state` report; `content` is everything after `367;`. State is
 * independent of serving metadata. Reject unsupported versions and non-booleans
 * rather than treating absent or invalid data as clean. */
export function parseToolState(content: string): ToolState | null {
  const record = parseToolPayload(content, 'state');
  return record && record.v === 1 && typeof record.dirty === 'boolean' ? { dirty: record.dirty } : null;
}

/** Where an `open` shows its target: the host's reusable preview pane, this
 *  Tool's own pane in its place, or another pane (one already showing the
 *  target included). */
const TOOL_OPEN_PLACEMENTS = ['preview', 'current', 'new'] as const;
export type ToolOpenPlacement = typeof TOOL_OPEN_PLACEMENTS[number];

export interface ToolOpen {
  path: string;
  /** `new` when unstated. */
  in: ToolOpenPlacement;
  /** The user picked this exact file in the Tool's page, so the host opens it
   *  without asking first; a target that came from content (a link in a
   *  document) is not. The host cannot check it: it spares a user's own pick
   *  a question, and bounds nothing against the Tool itself. */
  trusted: boolean;
  /** Decoded heading, separate from the native filesystem path. */
  fragment?: string;
}

/** C0, DEL, and C1 controls. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/;

export function validToolFragment(value: unknown): value is string {
  return typeof value === 'string' && withinBytes(value, FIELD_LIMIT) && !CONTROLS.test(value);
}

/** Each optional `open` field is absent or valid. */
function validOpenFields(placement: unknown, trusted: unknown, fragment: unknown): boolean {
  return (placement === undefined || TOOL_OPEN_PLACEMENTS.includes(placement as ToolOpenPlacement))
    && (trusted === undefined || typeof trusted === 'boolean')
    && (fragment === undefined || validToolFragment(fragment));
}

/** An absolute native path: POSIX, or a Windows drive path. Never a URL, a
 * relative path, or one carrying a control character. */
export function validToolOpenPath(value: unknown): value is string {
  return typeof value === 'string' && withinBytes(value, FIELD_LIMIT)
    && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) && !CONTROLS.test(value);
}

/** Parse an `open` request; `content` is everything after `367;`. An absent
 * `in` is `new`, an absent `trusted` false; any other value refuses the whole. */
export function parseToolOpen(content: string): ToolOpen | null {
  const record = parseToolPayload(content, 'open');
  if (!record || record.v !== 1 || !validToolOpenPath(record.path)) return null;
  if (!validOpenFields(record.in, record.trusted, record.fragment)) return null;
  return { path: record.path, in: (record.in ?? 'new') as ToolOpenPlacement, trusted: record.trusted === true,
    ...(record.fragment === undefined ? {} : { fragment: record.fragment as string }) };
}

export interface ServeOptions {
  /** The port to frame; omitted by a terminal-only Tool declaring only how it stops. */
  port?: number;
  /** The same-origin path to open on `port`. */
  path?: string;
  /** The same-origin path on `port` the host POSTs a save request to. Put an
   *  unguessable token in it: any local page can reach a loopback port. */
  save?: string;
  /** Safe to stop: args alone restart this run, and it may emit
   *  `dehydrateSequence` on the graceful-stop signal (Ctrl+C / `SIGINT`). */
  dehydrate?: boolean;
  /** Re-key this run's own Surface; never dedupes (`ToolAnnounce.key`). */
  key?: string[];
}

/** The `serve` announcement a Tool writes once its server listens: the port to
 * frame and, optionally, the same-origin path to open on it, whether the host
 * may stop it while idle, and a runtime re-key. Throws on a value the host
 * would ignore. */
export function serveSequence({ port, path, save, dehydrate, key }: ServeOptions): string {
  if (port !== undefined && readPort(port) === null) throw new RangeError(`not a TCP port: ${port}`);
  if (path !== undefined && (port === undefined || !validToolServePath(path))) throw new RangeError(`not a same-origin path: ${JSON.stringify(path)}`);
  if (save !== undefined && (port === undefined || !validToolServePath(save))) throw new RangeError(`not a same-origin save path: ${JSON.stringify(save)}`);
  if (dehydrate !== undefined && typeof dehydrate !== 'boolean') throw new TypeError('dehydrate must be a boolean');
  // The host drops a whole key on one bad element and cleans the rest, so only
  // a key it reads back unchanged is written.
  if (key !== undefined && readKey(key)?.every((element, i) => element === key[i]) !== true) throw new RangeError(`not a Tool key: ${JSON.stringify(key)}`);
  if (port === undefined && dehydrate === undefined && key === undefined) throw new RangeError('a serve announcement must state a port, a key, or dehydrate');
  return sequence('serve', {
    ...(port !== undefined ? { port } : {}), ...(path !== undefined ? { path } : {}),
    ...(save !== undefined ? { save } : {}),
    ...(dehydrate !== undefined ? { dehydrate } : {}),
    ...(key !== undefined ? { key } : {}), v: 1,
  });
}

/** The `state` report a Tool writes whenever its unsaved state changes. */
export function stateSequence({ dirty }: ToolState): string {
  if (typeof dirty !== 'boolean') throw new TypeError('dirty must be a boolean');
  return sequence('state', { v: 1, dirty });
}

/** The `open` request a Tool writes to show `path` in the preview pane, in
 * place of itself, or in another pane (`in`), `trusted` only for a file the
 * user picked in its page. The host answers nothing. Throws on values it would
 * ignore. */
export function openSequence({ path, in: placement, trusted, fragment }: Pick<ToolOpen, 'path'> & Partial<ToolOpen>): string {
  if (!validToolOpenPath(path)) throw new RangeError(`not an absolute path: ${JSON.stringify(path)}`);
  if (!validOpenFields(placement, trusted, fragment)) throw new TypeError('invalid open placement, trusted, or fragment');
  // JSON drops the undefined fields.
  return sequence('open', { v: 1, path, in: placement, trusted, fragment });
}

export interface ToolDehydrate {
  /** The whole payload as the Tool emitted it, which the host hands back verbatim. */
  payload: string;
}

/** Parse a `dehydrate` payload; `content` is everything after `367;`. The host
 * checks only its version and bound: the state is the Tool's own business,
 * handed back verbatim (`docs/specs/dor-tool.md` -> Reaping). */
export function parseToolDehydrate(content: string): ToolDehydrate | null {
  const state = dehydratedState(content);
  return state === null ? null : { payload: content.slice('dehydrate;'.length) };
}

/** A v1 `dehydrate` payload's state, or null. */
function dehydratedState(content: string): unknown {
  const record = parseToolPayload(content, 'dehydrate');
  return record && record.v === 1 && record.state !== undefined ? record.state : null;
}

/** The `dehydrate` payload a Tool writes on the graceful-stop signal, just
 * before it exits: small JSON it reads back with `readDehydrated` when the
 * host restarts it. Never a document — the host refuses one past its limit,
 * and the Tool then restarts from its args alone. */
export function dehydrateSequence(state: unknown): string {
  if (state === undefined || state === null) throw new TypeError('dehydrate state must be a JSON value other than null');
  // The host hands it back in a URL and drops one that encodes past its limit.
  if (rehydrateValue({ v: 1, state }).length > REHYDRATE_PARAM_LIMIT) throw new RangeError('dehydrate state exceeds its encoded size limit');
  return sequence('dehydrate', { v: 1, state }, escapeC1);
}

/** JSON leaves DEL and the C1 controls raw, and a C1 ST inside a string would
 *  end the sequence early; the state is the Tool's own, so escape rather than
 *  refuse (docs/specs/dor-tool.rationale.md -> OSC 367). */
function escapeC1(raw: string): string {
  return raw.replace(/[\u007f-\u009f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** The state a rehydrated Tool's page was handed — pass its first request's
 * `REHYDRATE_PARAM` value — or null for none: a missing, malformed,
 * oversized, or unknown-version value means start from args alone, never fail. */
export function readDehydrated<T = unknown>(value: string | null | undefined): T | null {
  const held = readRehydrateParam(value);
  return held && held.state !== undefined ? held.state as T : null;
}

/** What a run's page was handed in its first request's `REHYDRATE_PARAM`
 *  value: the state and the heading an `open` named, each when present; null
 *  for anything that is not base64url of a v1 object of that shape. */
export function readRehydrateParam(value: string | null | undefined): { state?: unknown; fragment?: string } | null {
  const json = typeof value === 'string' ? fromBase64url(value) : null;
  let record: unknown;
  try { record = json === null ? null : JSON.parse(json); } catch { return null; }
  if (!isRecord(record) || record.v !== 1 || record.state === null
    || (record.fragment !== undefined && !validToolFragment(record.fragment))) return null;
  return { ...record.state !== undefined && { state: record.state }, ...record.fragment !== undefined && { fragment: record.fragment } };
}

/** The query parameter a host adds to the first load of a Tool run's page
 *  when it holds a state for that run. */
export const REHYDRATE_PARAM = 'rehydrate';
/** The longest `REHYDRATE_PARAM` value a host appends, in characters: the
 *  base64url of 3,072 bytes of JSON. Past it the run starts from its
 *  arguments. It keeps the request line, beside a path at its own limit,
 *  inside the 8 KB a server commonly allows one. */
export const REHYDRATE_PARAM_LIMIT = 4096;
/** The parameter's value: base64url, unpadded, of the JSON's UTF-8 bytes,
 *  four characters for every three bytes in any language. */
const rehydrateValue = (record: object): string => base64url(JSON.stringify(record));

function base64url(text: string): string {
  const bytes = encoder.encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const strictDecoder = new TextDecoder('utf-8', { fatal: true });
/** The UTF-8 text `value` encodes as `base64url` would write it, or null:
 *  padding, another alphabet, and trailing bits are refused. */
function fromBase64url(value: string): string | null {
  if (value.length > REHYDRATE_PARAM_LIMIT || !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) return null;
  try {
    const text = strictDecoder.decode(Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
    return base64url(text) === value ? text : null;
  } catch { return null; }
}

/** What a host opens for the first load of a run it holds a state for: `url`
 *  with `REHYDRATE_PARAM` carrying, as `rehydrateValue` encodes it, the JSON `{"v":1,"state":…}` (the
 *  `dehydrate` `payload` the Tool wrote), plus `"fragment"` when an `open` named a
 *  heading, or `{"v":1,"fragment":"…"}` alone; appended to an existing query,
 *  before any hash. `url` unchanged when it holds neither (a payload that is
 *  not a JSON object, or whose state is `false`, a stop that kept nothing, is
 *  none), or the encoded value passes `REHYDRATE_PARAM_LIMIT`. */
export function rehydrateUrl(url: string, { payload, fragment }: { payload?: string; fragment?: string }): string {
  let record: Record<string, unknown> | null = null;
  try { const parsed: unknown = payload === undefined ? null : JSON.parse(payload); if (isRecord(parsed) && parsed.state !== false) record = parsed; } catch { /* none */ }
  if (!record && fragment === undefined) return url;
  record ??= { v: 1 };
  const value = rehydrateValue({ ...record, ...fragment !== undefined && { fragment } });
  if (value.length > REHYDRATE_PARAM_LIMIT) return url;
  const target = new URL(url);
  target.search = `${target.search ? `${target.search}&` : '?'}${REHYDRATE_PARAM}=${value}`;
  return target.href;
}

/** `url` without `REHYDRATE_PARAM`, the rest of its query kept as spelled: the
 *  address a host remembers, or a page shows, once the first load has read it. */
export function withoutRehydrateParam(url: string): string {
  let target: URL;
  try { target = new URL(url); } catch { return url; }
  const parts = target.search.slice(1).split('&');
  const kept = parts.filter(part => part.split('=', 1)[0] !== REHYDRATE_PARAM);
  if (kept.length === parts.length) return url;
  target.search = kept.join('&');
  return target.href;
}

/** The body the host POSTs, as `application/json`, to a Tool's announced
 *  `save` path on its serving port. */
export const TOOL_SAVE_REQUEST = { v: 1 } as const;

/** The longest reply body, in UTF-8 bytes, a host reads; a longer one is not
 *  a save reply. */
export const TOOL_SAVE_REPLY_LIMIT = 4096;
const SAVE_ERROR_LIMIT = 1000;

/** A Tool's answer to the save request, sent with a 2xx status. Saved only
 *  when `dirty` is false and there is no `error`. */
export interface ToolSaveReply { dirty: boolean; error?: string }

/** Parse a save reply body, sanitizing its error text for display; null for
 *  anything else, another version included — never throws. */
export function parseToolSaveReply(body: string): ToolSaveReply | null {
  if (!withinBytes(body, TOOL_SAVE_REPLY_LIMIT)) return null;
  let record: unknown;
  try { record = JSON.parse(body); } catch { return null; }
  if (!isRecord(record) || record.v !== 1 || typeof record.dirty !== 'boolean'
    || (record.error !== undefined && typeof record.error !== 'string')) return null;
  return { dirty: record.dirty, ...(typeof record.error === 'string' ? { error: sanitizeText(record.error, SAVE_ERROR_LIMIT) ?? 'Save failed.' } : {}) };
}

/** The reply body a Tool answers the save request with. Throws on a value the
 *  host would refuse. */
export function toolSaveReply({ dirty, error }: ToolSaveReply): string {
  if (typeof dirty !== 'boolean') throw new TypeError('dirty must be a boolean');
  if (error !== undefined && typeof error !== 'string') throw new TypeError('error must be a string');
  const body = JSON.stringify({ v: 1, dirty, ...(error === undefined ? {} : { error }) });
  if (!withinBytes(body, TOOL_SAVE_REPLY_LIMIT)) throw new RangeError('save reply exceeds its size limit');
  return body;
}

function sequence(verb: string, payload: object, encode: (raw: string) => string = raw => raw): string {
  // JSON escaping can expand a field beyond its own bound. The host caps the
  // serialized payload before parsing, so never emit a sequence it will ignore.
  const raw = encode(JSON.stringify(payload));
  if (!withinBytes(raw, TOOL_PAYLOAD_LIMIT)) throw new RangeError('Tool payload exceeds its serialized size limit');
  return `\x1b]367;${verb};${raw}\x07`;
}
