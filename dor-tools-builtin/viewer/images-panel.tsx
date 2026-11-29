import { useState, type KeyboardEvent } from 'react';
import { $getRoot, $isElementNode, getNearestEditorFromDOMNode, type LexicalEditor, type LexicalNode } from 'lexical';
import { $isImageNode, $isTableNode, ImageNode, NESTED_EDITOR_UPDATED_COMMAND, type TableNode } from '@mdxeditor/editor';
import { editableImageType, fileViewerFormat } from '../src/file-viewer-format';
import { ABSOLUTE_IMAGE_ROUTE, IMAGES_ROUTE, isAbsoluteLocalPath, nameStart } from '../src/image-format';
import { isComposingKey } from './composing';
import { message, request } from './document-session';

/** A relative image `src` as the `/`-separated path, relative to the document's
 * folder, that the `images/` route takes, or null
 * for a URL, an absolute path, or one leaving the document's folder. */
export function localImagePath(src: string): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(src) || src.startsWith('/') || src.startsWith('\\')) return null;
  let path: string;
  try { path = decodeURIComponent(src.split(/[?#]/, 1)[0]); } catch { return null; }
  const parts = path.split('/').filter(part => part !== '.');
  return parts.length && !parts.some(part => part === '..' || part === '') ? parts.join('/') : null;
}

/** An absolute `src` as the local path the `image-at` route takes, or null
 * for a relative path or a URL. */
export function absoluteImagePath(src: string): string | null {
  if (!isAbsoluteLocalPath(src)) return null;
  try { return decodeURIComponent(src.split(/[?#]/, 1)[0]); } catch { return null; }
}

/** The local file a document image's `src` names: its `localImagePath` or
 * its `absoluteImagePath`; null for a URL or a path leaving the folder. */
export const imagePath = (src: string): string | null => localImagePath(src) ?? absoluteImagePath(src);

/** Whether `path`, an `imagePath`, names an SVG. */
export const isSvgPath = (path: string | null): boolean => !!path && fileViewerFormat(path)?.mime === 'image/svg+xml';

/** Whether SVG markup `text`'s root element states an absolute width. */
export function svgStatesWidth(text: string): boolean {
  const width = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement.getAttribute('width')?.trim();
  return !!width && !width.endsWith('%');
}

/** Whether `path`, an `imagePath`, opens as a document: a PNG or JPEG in
 * the image editor, an SVG in its viewer. */
export const openableImage = (path: string | null): path is string => !!path && (!!editableImageType(path) || isSvgPath(path));

/** What opening `path`, an `openableImage`, does: edit a PNG or JPEG, open an SVG. */
export const openVerb = (path: string) => isSvgPath(path) ? 'Open' : 'Edit';

/** `path`, an `imagePath`, as it is spelled in a document link or after a viewer route. */
export const pathRoute = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** A fresh URL per document load also invalidates the browser's live-image cache. */
export const imageUrl = (src: string, generation: number) => {
  const path = localImagePath(src), absolute = path === null ? absoluteImagePath(src) : null;
  return path !== null ? `${IMAGES_ROUTE}${pathRoute(path)}?v=${generation}`
    : absolute !== null ? `${ABSOLUTE_IMAGE_ROUTE}?path=${encodeURIComponent(absolute)}&v=${generation}` : src;
};

/** The editors MDXEditor nests in `element`, an editor's root or a table's:
 * one per table cell. */
const nestedEditors = (element: HTMLElement | null): LexicalEditor[] =>
  Array.from(element?.querySelectorAll('[data-lexical-editor]') ?? []).flatMap(cell => {
    const editor = getNearestEditorFromDOMNode(cell);
    return editor?.getRootElement() === cell ? [editor] : [];
  });

/** The image and table nodes of the editor whose state is being read or
 * updated, in order; an image in a table is in its cell's own editor. */
function $imagesAndTables(): (ImageNode | TableNode)[] {
  const found: (ImageNode | TableNode)[] = [];
  const visit = (node: LexicalNode) => {
    if ($isImageNode(node) || $isTableNode(node)) found.push(node);
    else if ($isElementNode(node)) node.getChildren().forEach(visit);
  };
  visit($getRoot());
  return found;
}

/** Applies `change` to every image node of the document `root` edits, its
 * table cells' included, in discrete updates: a cell's change reaches the
 * document's Markdown before this returns (`handOffImageEdits`). */
function updateImages(root: LexicalEditor, change: (node: ImageNode) => void): void {
  for (const editor of [root, ...nestedEditors(root.getRootElement())]) {
    editor.update(() => {
      for (const node of $imagesAndTables()) if ($isImageNode(node)) change(node);
    }, { discrete: true });
  }
}

/** Hands table cell `editor`'s contents to its table whenever its image node
 * `key` changes or goes (a resize or rename, MDXEditor's image
 * dialog or delete), as the cell otherwise does only when it loses focus, so
 * the document's Markdown has the change at once: within a discrete update's
 * commit. Returns what stops it. */
export function handOffImageEdits(editor: LexicalEditor, key: string): () => void {
  return editor.registerMutationListener(ImageNode, mutations => {
    if (mutations.has(key)) editor.dispatchCommand(NESTED_EDITOR_UPDATED_COMMAND, undefined);
  }, { skipInitialization: true });
}

/** The image sources in the document `root` edits, its table cells'
 * included, in order: the first spelling of each local file
 * (`imagePath`), and each other source once. */
export function imageSources(root: LexicalEditor): string[] {
  const found = new Map<string, string>();
  const read = (editor: LexicalEditor) => editor.getEditorState().read(() => {
    for (const node of $imagesAndTables()) {
      if ($isImageNode(node)) {
        const src = node.getSrc(), file = imagePath(src) ?? src;
        if (!found.has(file)) found.set(file, src);
      } else nestedEditors(editor.getElementByKey(node.getKey())).forEach(read);
    }
  });
  read(root);
  return [...found.values()];
}

/** `src` with its file name replaced by `name`, keeping its folder and
 * spelling style, so that it reads back as `path`, the renamed file: escaped
 * when the old name was, or when the raw name would not read back (a `#`,
 * `?` or `%` in it). */
export function renamedSource(src: string, name: string, path: string): string {
  const base = src.split(/[?#]/, 1)[0];
  const folder = base.slice(0, nameStart(base));
  const raw = folder + name;
  return /%[\da-f]{2}/i.test(base.slice(folder.length)) || imagePath(raw) !== path ? folder + encodeURIComponent(name) : raw;
}

/** Points every source in the document `root` edits that names `from`, an
 * `imagePath`, however it is spelled, at the file renamed to `to`. */
export function renameImageSources(root: LexicalEditor, from: string, to: string): void {
  const name = to.slice(nameStart(to));
  updateImages(root, node => {
    const src = node.getSrc();
    if (imagePath(src) === from) node.setSrc(renamedSource(src, name, to));
  });
}

/** The rename field's keys: Enter commits and Escape reverts, except while an
 * IME composition owns the key. */
export function renameKey(event: KeyboardEvent, commit: () => void, revert: () => void): void {
  if (isComposingKey(event.nativeEvent)) return;
  if (event.key === 'Enter') { event.preventDefault(); commit(); }
  if (event.key === 'Escape') { event.preventDefault(); revert(); }
}

function ImageRow({ src, editor, generation, onEdit }: { src: string; editor: LexicalEditor; generation: number; onEdit(path: string): void }) {
  const path = imagePath(src);
  const openable = openableImage(path) ? path : null;
  const name = path === null ? src : path.slice(nameStart(path));
  const folder = path === null ? '' : path.slice(0, nameStart(path));
  const [draft, setDraft] = useState(name);
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  async function commit() {
    const next = draft.trim();
    if (!path || !next || next === name || state.busy) { setDraft(name); return; }
    setState({ busy: true });
    try {
      await request('rename', { from: path, to: folder + next });
      renameImageSources(editor, path, folder + next);
      setState({});
    } catch (error) { setState({ error: message(error) }); }
  }
  return (
    <li data-document-image={openable === null ? undefined : pathRoute(openable)}>
      <img src={imageUrl(src, generation)} alt="" loading="lazy" />
      {path === null
        ? <span className="image-name" data-tip-text={src}>{src}</span>
        : <input className="image-name" value={draft} disabled={state.busy} aria-label={`Rename ${name}`} spellCheck={false}
            onChange={event => { setDraft(event.target.value); setState({}); }}
            onBlur={() => void commit()}
            onKeyDown={event => renameKey(event, () => void commit(), () => { setDraft(name); setState({}); })} />}
      {openable !== null && <button type="button" className="image-edit" data-tip-text={`${openVerb(openable)} ${name}`} onClick={() => onEdit(openable)}>{openVerb(openable)}</button>}
      {folder && <span className="image-folder" data-tip-text={path!}>{folder}</span>}
      {state.error && <span className="image-error" role="alert">{state.error}</span>}
    </li>
  );
}

/** Every image the document shows; local ones rename on disk at once, and
 * their links in the document change with the next save. PNG, JPEG, and SVG
 * open as documents through `onEdit`. */
export function ImagesPanel({ editor, sources, generation, onEdit }: { editor: LexicalEditor; sources: string[]; generation: number; onEdit(path: string): void }) {
  return (
    <section className="images-panel" aria-label="Images">
      {sources.length
        ? <ul>{sources.map(src => <ImageRow key={src} src={src} editor={editor} generation={generation} onEdit={onEdit} />)}</ul>
        : <p>No images. Paste one to save it beside this file.</p>}
      <p className="hint">Renaming moves the file now; save to keep this document's links.</p>
    </section>
  );
}
