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
/** Whether `value` fits `limit` UTF-8 bytes. Every wire limit counts bytes, so
 *  a host in any language measures it alike. A UTF-16 unit is never more than
 *  its UTF-8 bytes, so a string past `limit` units is never encoded. */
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
  /** `never` vetoes reaping this run; `respawn` is the default. */
  persist: 'respawn' | 'never' | null;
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
  if (!record) return null;
  // A payload that names a version this parser does not speak is refused whole
  // rather than half-honored: a v2 `serve` may reuse a field name for something
  // else. `v` is optional — an omitted one is v1, the shipped shape — but a
  // stated one must be 1 (`docs/specs/dor-tool.md` -> OSC 367).
  if (record.v !== undefined && record.v !== 1) return null;

  const announce: ToolAnnounce = {
    port: readPort(record.port),
    ...(validToolServePath(record.path) ? { path: record.path } : {}),
    ...(validToolServePath(record.save) ? { save: record.save } : {}),
    name: sanitize(record.name, NAME_LIMIT),
    key: readKey(record.key),
    dehydrate: record.dehydrate === true,
    persist: record.persist === 'never' ? 'never' : record.persist === 'respawn' ? 'respawn' : null,
  };
  // An announcement that says nothing actionable is not an announcement. A
  // reaping declaration alone is actionable: a terminal-only Tool has no port.
  if (announce.port === null && announce.name === null && announce.key === null
    && !announce.dehydrate && announce.persist === null) return null;
  return announce;
}

/** Reject authority changes rather than trying to repair process output. */
export function validToolServePath(value: unknown): value is string {
  return typeof value === 'string' && withinBytes(value, FIELD_LIMIT) && value.startsWith('/')
    && !value.startsWith('//') && !/[\\\u0000-\u0020\u007f-\u009f]/.test(value);
}

export interface ToolState { dirty: boolean }

/** Parse a `state` report; `content` is everything after `367;`. State is
 * independent of serving metadata. Reject unsupported versions and non-booleans
 * rather than treating absent or invalid data as clean. */
export function parseToolState(content: string): ToolState | null {
  const record = parseToolPayload(content, 'state');
  return record && record.v === 1 && typeof record.dirty === 'boolean' ? { dirty: record.dirty } : null;
}

export interface ToolOpen {
  path: string;
  preview: boolean;
  /** A document link: navigate its Surface, or use ordinary open placement. */
  disposition?: 'current' | 'other';
  /** Decoded heading, separate from the native filesystem path. */
  fragment?: string;
}

/** C0, DEL, and C1 controls. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/;

export function validToolFragment(value: unknown): value is string {
  return typeof value === 'string' && withinBytes(value, FIELD_LIMIT) && !CONTROLS.test(value);
}

/** A disposition is `current` or `other` and never a preview; a fragment needs one. */
function validOpenNavigation(preview: unknown, disposition: unknown, fragment: unknown): boolean {
  if (disposition !== undefined && (preview === true || (disposition !== 'current' && disposition !== 'other'))) return false;
  return fragment === undefined || (disposition !== undefined && validToolFragment(fragment));
}

/** An absolute native path: POSIX, or a Windows drive path. Never a URL, a
 * relative path, or one carrying a control character. */
export function validToolOpenPath(value: unknown): value is string {
  return typeof value === 'string' && withinBytes(value, FIELD_LIMIT)
    && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) && !CONTROLS.test(value);
}

/** Parse an `open` request; `content` is everything after `367;`. `preview`
 * defaults to false, as `dor open` does. */
export function parseToolOpen(content: string): ToolOpen | null {
  const record = parseToolPayload(content, 'open');
  if (!record || record.v !== 1 || !validToolOpenPath(record.path)) return null;
  if (record.preview !== undefined && typeof record.preview !== 'boolean') return null;
  if (!validOpenNavigation(record.preview, record.disposition, record.fragment)) return null;
  return { path: record.path, preview: record.preview === true,
    ...(record.disposition === undefined ? {} : { disposition: record.disposition as ToolOpen['disposition'] }),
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
  /** `never` vetoes reaping this run. */
  persist?: 'respawn' | 'never';
  /** Re-key this run's own Surface; never dedupes (`ToolAnnounce.key`). */
  key?: string[];
}

/** The `serve` announcement a Tool writes once its server listens: the port to
 * frame and, optionally, the same-origin path to open on it, whether the host
 * may stop it while idle, and a runtime re-key. Throws on a value the host
 * would ignore. */
export function serveSequence({ port, path, save, dehydrate, persist, key }: ServeOptions): string {
  if (port !== undefined && readPort(port) === null) throw new RangeError(`not a TCP port: ${port}`);
  if (path !== undefined && (port === undefined || !validToolServePath(path))) throw new RangeError(`not a same-origin path: ${JSON.stringify(path)}`);
  if (save !== undefined && (port === undefined || !validToolServePath(save))) throw new RangeError(`not a same-origin save path: ${JSON.stringify(save)}`);
  if (dehydrate !== undefined && typeof dehydrate !== 'boolean') throw new TypeError('dehydrate must be a boolean');
  if (persist !== undefined && persist !== 'respawn' && persist !== 'never') throw new RangeError(`not a persist policy: ${JSON.stringify(persist)}`);
  // The host drops a whole key on one bad element and cleans the rest, so only
  // a key it reads back unchanged is written.
  if (key !== undefined && readKey(key)?.every((element, i) => element === key[i]) !== true) throw new RangeError(`not a Tool key: ${JSON.stringify(key)}`);
  if (port === undefined && dehydrate !== true && persist === undefined && key === undefined) throw new RangeError('a serve announcement must state a port, a key, or how the Tool stops');
  return sequence('serve', {
    ...(port !== undefined ? { port } : {}), ...(path !== undefined ? { path } : {}),
    ...(save !== undefined ? { save } : {}),
    ...(dehydrate !== undefined ? { dehydrate } : {}), ...(persist !== undefined ? { persist } : {}),
    ...(key !== undefined ? { key } : {}), v: 1,
  });
}

/** The `state` report a Tool writes whenever its unsaved state changes. */
export function stateSequence({ dirty }: ToolState): string {
  if (typeof dirty !== 'boolean') throw new TypeError('dirty must be a boolean');
  return sequence('state', { v: 1, dirty });
}

/** The `open` request a Tool writes to show `path` in the Workspace's preview
 * slot (`preview`), open it as `dor open` would, or navigate a document with
 * `disposition`. The host answers nothing. Throws on values it would ignore. */
export function openSequence({ path, preview = false, disposition, fragment }: Omit<ToolOpen, 'preview'> & { preview?: boolean }): string {
  if (!validToolOpenPath(path)) throw new RangeError(`not an absolute path: ${JSON.stringify(path)}`);
  if (typeof preview !== 'boolean') throw new TypeError('preview must be a boolean');
  if (!validOpenNavigation(preview, disposition, fragment)) throw new TypeError('invalid open disposition or fragment');
  // JSON drops the undefined fields, keeping a plain open's legacy shape.
  return sequence('open', { v: 1, path, preview, disposition, fragment });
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
  return typeof value === 'string' ? dehydratedState(`dehydrate;${value}`) as T | null : null;
}

/** The query parameter a host adds to the first load of a Tool run's page
 *  when it holds a state for that run. */
export const REHYDRATE_PARAM = 'rehydrate';
/** The longest encoded `REHYDRATE_PARAM` value a host appends: past it the run
 *  starts from its arguments. It keeps the request line, beside a path at its
 *  own limit, inside the 8 KB a server commonly allows one. */
export const REHYDRATE_PARAM_LIMIT = 4096;
const rehydrateValue = (record: object): string => encodeURIComponent(JSON.stringify(record));

/** What a host opens for the first load of a run it holds a state for: `url`
 *  with `REHYDRATE_PARAM` carrying the JSON `{"v":1,"state":…}` (the
 *  `dehydrate` `payload` the Tool wrote), plus `"fragment"` when a link named a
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
