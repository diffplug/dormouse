/** The image half of the editor routes (`editor-routes.ts`): the formats,
 * signatures, pasted names, bounds, and route names the editor pages, the
 * Node viewers, and the website playground's viewers share. Browser-safe. */
import { fileViewerFormat } from './file-viewer-format.js';
import { HttpError } from './viewer-http.js';

/** A size bound and the 413 message past it. */
export interface SizeBound { limit: number; message: string }
/** Bound on one image's bytes: a read for editing, or a save. */
export const IMAGE_BOUND: SizeBound = { limit: 32 * 1024 * 1024, message: 'Images are limited to 32 MiB.' };
/** `IMAGE_BOUND`, for a paste. */
export const PASTE_BOUND: SizeBound = { limit: IMAGE_BOUND.limit, message: 'Pasted images are limited to 32 MiB.' };
/** The response header carrying an editable image's revision, which its save
 * echoes as the `version` query parameter. */
export const VERSION_HEADER = 'X-Dor-Version';
/** The Markdown editor's image display route, followed by a document-relative path. */
export const IMAGES_ROUTE = 'images/';
/** The Markdown editor's display route for an image named by an absolute
 * path, its `path` query parameter; served only when that path's realpath is
 * at or under the document's folder, as `IMAGES_ROUTE`'s are. */
export const ABSOLUTE_IMAGE_ROUTE = 'image-at';
/** Whether `path` is spelled as an absolute local path: `/…` (not a `//`
 * network path) or a Windows drive's `C:\…` or `C:/…`. */
export const isAbsoluteLocalPath = (path: string): boolean => /^(?:\/(?!\/)|[A-Za-z]:[\\/])/.test(path);
/** Where a document image path's file name starts: after its last `/`, or,
 * in a Windows drive path, its last `/` or `\`. */
export const nameStart = (path: string): number =>
  (/^[A-Za-z]:[\\/]/.test(path) ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) : path.lastIndexOf('/')) + 1;
// An image the Markdown editor shows can be opened directly; it never runs as a document there.
export const IMAGE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

/** `b[start, end)` as Latin-1 text. */
export const ascii = (b: Uint8Array, start: number, end: number): string => String.fromCharCode(...b.subarray(start, end));
/** Latin-1 text `s` as bytes: `ascii`'s inverse. */
export const latin1 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(s, c => c.charCodeAt(0));
/** The eight bytes every PNG opens with. */
export const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Whether `b` opens with the PNG signature. */
export const isPng = (b: Uint8Array): boolean => PNG_SIGNATURE.every((byte, i) => b[i] === byte);
/** Whether `b` opens with a JPEG's SOI and the marker after it. */
export const isJpeg = (b: Uint8Array): boolean => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** What may precede an SVG's root element, each as its opening and closing text. */
const SVG_PROLOG: readonly (readonly [string, string])[] = [['<?xml', '?>'], ['<!--', '-->'], ['<!DOCTYPE', '>']];

/** Whether `b` is markup whose root element is `<svg>`, within its first 64
 * KiB: after a BOM, only whitespace, an XML declaration, comments, and a
 * DOCTYPE may precede it. */
export function isSvg(b: Uint8Array): boolean {
  const text = new TextDecoder().decode(b.subarray(0, 64 * 1024));
  for (let at = text.startsWith('﻿') ? 1 : 0; ;) {
    while (/\s/.test(text.charAt(at))) at++;
    const part = SVG_PROLOG.find(([open]) => text.startsWith(open, at));
    if (!part) return /^<svg[\s/>]/.test(text.slice(at, at + 5));
    // A DOCTYPE's internal subset, in brackets, may hold `>`.
    const from = part[0] === '<!DOCTYPE' && /^[^>]*\[/.test(text.slice(at)) ? text.indexOf(']', at) : at + part[0].length;
    const end = from < 0 ? -1 : text.indexOf(part[1], from);
    if (end < 0) return false;
    at = end + part[1].length;
  }
}

interface PasteType { name: string; ext: string; magic: (b: Uint8Array) => boolean }
/** A pasted image's type, the name a message gives it, its file extension, and the signature its bytes must open with. */
const PASTE_TYPES: Record<string, PasteType> = {
  'image/png': { name: 'PNG', ext: 'png', magic: isPng },
  'image/jpeg': { name: 'JPEG', ext: 'jpg', magic: isJpeg },
  'image/gif': { name: 'GIF', ext: 'gif', magic: b => /^GIF8[79]a/.test(ascii(b, 0, 6)) },
  'image/webp': { name: 'WebP', ext: 'webp', magic: b => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP' },
  'image/svg+xml': { name: 'SVG', ext: 'svg', magic: isSvg },
};
const pasteType = (type: string): PasteType | undefined => Object.prototype.hasOwnProperty.call(PASTE_TYPES, type) ? PASTE_TYPES[type] : undefined;

/** The `PASTE_TYPES` type whose signature `bytes` opens with, if any. */
export const imageKind = (bytes: Uint8Array): string | undefined =>
  Object.keys(PASTE_TYPES).find(type => PASTE_TYPES[type].magic(bytes));

/** The name messages give image type `type` (a `PASTE_TYPES` one), such as "JPEG". */
export const imageTypeName = (type: string): string => pasteType(type)?.name ?? type;

/** Whether `path`'s extension names an image format. */
export const isImage = (path: string): boolean => !!fileViewerFormat(path)?.mime.startsWith('image/');

/** The file extension for a paste of Content-Type `type` whose bytes carry
 * that type's signature; else 415. */
export function pastedImageExtension(type: string, bytes: Uint8Array): string {
  const kind = pasteType(type);
  if (!kind) throw new HttpError(415, 'Paste a PNG, JPEG, GIF, WebP, or SVG image.');
  if (!kind.magic(bytes)) throw new HttpError(415, `The pasted data is not a valid ${kind.name} image.`);
  return kind.ext;
}

/** How many names a paste tries within one second before giving up. */
export const PASTE_ATTEMPTS = 100;
export const PASTE_EXHAUSTED_MESSAGE = 'Too many images pasted this second.';

const pad = (n: number) => String(n).padStart(2, '0');
/** The `n`th candidate name (from 1) for an image pasted at `now`: `image-YYYYMMDD-HHMMSS[-N].<ext>`. */
export function pastedImageName(now: Date, n: number, ext: string): string {
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `image-${stamp}${n > 1 ? `-${n}` : ''}.${ext}`;
}

/** Refuses a save over an editable image of type `mime` unless the request's
 * Content-Type `type` and the bytes' signature are both `mime`. */
export function checkImageSave(mime: string, type: string, bytes: Uint8Array): void {
  if (type !== mime || imageKind(bytes) !== mime) throw new HttpError(415, `Save this image as ${imageTypeName(mime)}.`);
}
