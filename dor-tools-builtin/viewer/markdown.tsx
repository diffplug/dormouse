import { createRef, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type FC } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal, flushSync } from 'react-dom';
import {
  $getNodeByKey, $getNearestNodeFromDOMNode, $isLineBreakNode, COMMAND_PRIORITY_HIGH, FOCUS_COMMAND, getNearestEditorFromDOMNode, HISTORIC_TAG, SKIP_DOM_SELECTION_TAG,
  type LexicalCommand, type LexicalEditor,
} from 'lexical';
import { syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import {
  $isImageNode, addExportVisitor$, addTableCellEditorChild$, createActiveEditorSubscription$, editImageToolbarComponent$, iconComponentFor$, ImageNode, INSERT_IMAGE_COMMAND, useCellValue,
  BlockTypeSelect, BoldItalicUnderlineToggles, codeBlockPlugin, codeMirrorPlugin, CodeToggle, CreateLink, diffSourcePlugin,
  DiffSourceToggleWrapper, frontmatterPlugin, headingsPlugin, imagePlugin, initialMarkdownNormalize$, InsertCodeBlock, InsertTable, InsertThematicBreak,
  linkDialogPlugin, linkDialogState$, openLinkEditDialog$, linkPlugin, listsPlugin, ListsToggle, markdownShortcutPlugin, markdownSourceEditorValue$, MDXEditor, muteChange$, NESTED_EDITOR_UPDATED_COMMAND, quotePlugin, realmPlugin,
  rootEditor$, Separator, viewMode$, tablePlugin, thematicBreakPlugin, toolbarPlugin, UndoRedo, type LexicalVisitor, type MDXEditorMethods, type MDXEditorProps, type Realm,
} from '@mdxeditor/editor';
import '@mdxeditor/editor/style.css';
import { checked, documentSession, loadingState, request, stateLabel, textSource, type DocumentSource, type DocumentState } from './document-session';
import { handOffImageEdits, imagePath, imageSources, imageUrl, ImagesPanel, openableImage, openVerb, pathRoute } from './images-panel';
import { ImageResizeHandles } from './image-resize';
import { commentsPlugin } from './markdown-comments';
import { markdownFormat } from './markdown-format';
import { markdownSafetyPlugin } from './markdown-safety';
import { pageTheme, subscribeTheme } from './page-theme';
import { mermaidDescriptor } from './mermaid-block';
import { SaveButton } from './save-button';
import { Signal } from './signal';
import { installTooltips } from './tooltip';
import './markdown.css';
import { MarkdownNavigation, headingFor } from './markdown-navigation';
import { isWebLink, markdownLink } from '../src/markdown-links';
import type { Reading } from '../src/editor-routes';

declare module '@mdxeditor/editor' {
  /** The command a paste or drop inserts an image node by, with the source
   * `imageUploadHandler` answered. Exported, but left out of the package's types. */
  export const INSERT_IMAGE_COMMAND: LexicalCommand<CreateImageNodeParameters>;
}

// Page state outside React, replaced whole on each change: the session reports
// into it, the editor's image nodes feed it, and components subscribe.
let store: { doc: DocumentState; error: string | null; images: string[]; panel: boolean; editor: LexicalEditor | null } =
  { doc: loadingState, error: null, images: [], panel: false, editor: null };
const changes = new Signal();
const update = (change: Partial<typeof store>) => { store = { ...store, ...change }; changes.emit(); };
const usePage = () => useSyncExternalStore(changes.subscribe, () => store);
const editorRef = createRef<MDXEditorMethods>();
let realm: Realm | undefined;
/** The Page's key, and the generation each document image's URL carries, so
 * a reload shows pixels changed on disk: remounting alone keeps stale ones. */
let loads = 0;

const scroller = () => document.querySelector<HTMLElement>(realm?.getValue(viewMode$) === 'source' ? '.mdxeditor-source-editor .cm-scroller' : '.mdxeditor-root-contenteditable');
const nextPaint = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
/** Scrolls to the heading `fragment` names, or shows that it is not there. */
function scrollToHeading(fragment: string) {
  const heading = headingFor(fragment), scroll = scroller();
  if (heading && scroll) scroll.scrollTop += heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  else update({ error: `Heading not found: #${fragment}` });
}

/** Where this page's run was handed to open, from its first load. */
let handed: Reading | undefined;
/** Opens the first load at what its run was handed: a reading position, else a heading. */
async function restore() {
  const { position, fragment } = handed ?? {};
  if (!store.doc.loaded || (!position && !fragment)) return;
  if (position) realm?.pub(viewMode$, position.mode);
  await nextPaint();
  const scroll = scroller();
  if (!position) scrollToHeading(fragment!);
  else if (scroll) scroll.scrollTop = position.top;
}

let positionTimer: ReturnType<typeof setTimeout> | undefined;
/** Sends the reading position to the viewer, whose `dehydrate` payload it is. */
function reportPosition(): Promise<void> {
  clearTimeout(positionTimer);
  const position = { mode: realm?.getValue(viewMode$) === 'source' ? 'source' : 'rich-text', top: scroller()?.scrollTop ?? 0 };
  return request('position', position).then(() => {}, () => {});
}
const schedulePosition = () => { clearTimeout(positionTimer); positionTimer = setTimeout(() => void reportPosition(), 300); };
// Scroll events do not bubble; either mode's scroller reaches the capture phase.
document.addEventListener('scroll', schedulePosition, true);

function followLink(href: string, disposition: 'current' | 'other' = 'current') {
  realm?.pub(linkDialogState$, { type: 'inactive' });
  // A heading in this document is the page's own to scroll: no `open`.
  const link = disposition === 'current' ? markdownLink(href) : null;
  if (link?.path === '' && link.fragment) { scrollToHeading(link.fragment); return; }
  // After the page's state and position land, so the host reads both before the `open`.
  void Promise.all([session.reported(), reportPosition()]).then(() => request('open', { href, disposition })).catch(reason => session.fail(reason));
}
function editLink(anchor: HTMLAnchorElement) {
  const editor = getNearestEditorFromDOMNode(anchor);
  if (!editor) return;
  editor.focus();
  editor.update(() => { $getNearestNodeFromDOMNode(anchor)?.selectStart(); }, { onUpdate: () => realm?.pub(openLinkEditDialog$, undefined) });
}
/** Table cell editors holding text their table has not taken yet. MDXEditor
 * edits each cell in its own editor and copies it into the document only on
 * Tab, Enter, or blur, so until then `getMarkdown()` does not have it. */
const pendingCells = new Set<LexicalEditor>();

/** Hands each pending cell's text to its table, as leaving the cell would, so
 * `getMarkdown()` has it. A cell mid-composition keeps its text, and stays
 * pending: handing it off would cut the input method's conversion short. */
function handOffCells() {
  for (const cell of [...pendingCells]) {
    if (cell.isComposing()) continue;
    const focused = cell.getRootElement()?.contains(document.activeElement);
    cell.dispatchCommand(NESTED_EDITOR_UPDATED_COMMAND, undefined);
    pendingCells.delete(cell);
    // The hand-off clears the table's active cell, as leaving it does; the
    // user is still typing there, so it is made active again.
    if (focused) cell.dispatchCommand(FOCUS_COMMAND, new FocusEvent('focus'));
  }
}

/** Rendered in every table cell's editor: marks the cell pending on each edit
 * of its contents, so the document reads unsaved at once. It finds the cell's
 * editor through the DOM, beside which MDXEditor renders it. */
function CellEdits() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current?.parentElement?.querySelector('[data-lexical-editor]');
    const cell = element ? getNearestEditorFromDOMNode(element) : null;
    if (!cell || cell.getRootElement() !== element) return;
    const stop = cell.registerUpdateListener(({ dirtyElements, dirtyLeaves, tags }) => {
      // A selection or focus change dirties no node.
      if (!dirtyElements.size && !dirtyLeaves.size) return;
      // The table writing its own contents back in (an undo in the document)
      // is not the user's edit, and leaves the cell matching its table.
      if (tags.has(HISTORIC_TAG) && tags.has(SKIP_DOM_SELECTION_TAG)) {
        if (pendingCells.delete(cell)) session.changed();
        return;
      }
      pendingCells.add(cell);
      session.changed();
    });
    return () => { stop(); pendingCells.delete(cell); };
  }, []);
  return <span ref={ref} hidden />;
}

/** The file's text as loaded, trimmed at the end as a save trims it, until a
 * save replaces the file. MDXEditor's source mode otherwise shows the rich
 * editor's export, which reformats the whole document. */
let loadedText: string | null = null;

/** The document's text, unless the file no longer opens rich: then the page
 * reloads, and its `view` route serves the source editor, so MDXEditor never
 * loads what a save would restructure. A Reload of a file changed on disk, or
 * a change between `view` and the first load, reaches it. */
const markdownSource: DocumentSource<string> = {
  async load() {
    const { text, version, name, editing, reading } = await request('source');
    handed ??= reading ?? {};
    if (editing !== 'rich') {
      location.reload();
      return new Promise(() => {});
    }
    return { content: text, version, name };
  },
  async save(text, version) {
    const saved = await textSource.save(text, version);
    loadedText = null;
    return saved;
  },
};

// The editor trims the document; saves end it with one newline, and the server
// restores the file's line endings.
const session = documentSession<string>({
  snapshot() {
    handOffCells();
    const markdown = editorRef.current!.getMarkdown();
    return { content: markdown ? `${markdown}\n` : '', mark: markdown };
  },
  holds: mark => !pendingCells.size && editorRef.current?.getMarkdown() === mark,
  apply(text) {
    // A reload mounts a fresh editor: its own normalization is then not an edit, and undo starts over.
    uploadedWidths.clear();
    const markdown = text.replace(/\r\n?/g, '\n');
    loadedText = markdown.trimEnd();
    flushSync(() => root.render(<Page key={++loads} markdown={markdown} />));
  },
}, {
  report(doc) { update({ doc }); },
  fail(error) { update({ error }); },
}, markdownSource);

/** The image node `key`'s source; null once it is gone. */
const nodeSource = (editor: LexicalEditor, key: string): string | null =>
  editor.getEditorState().read(() => { const node = $getNodeByKey(key); return $isImageNode(node) ? node.getSrc() : null; });

/** Open through the same handler selection and dirty consent as a document link. */
const editImage = (path: string) => followLink(pathRoute(path));

let listing = false;
/** Lists the document's images again, once for however many changes call
 * this in a task. */
function refreshImages() {
  if (listing) return;
  listing = true;
  queueMicrotask(() => {
    listing = false;
    if (store.editor) update({ images: imageSources(store.editor) });
  });
}

/** MDXEditor's own image toolbar (delete, settings), which it does not export; read before `imagePlugin` replaces it. */
let DefaultImageToolbar: ComponentType<ImageChromeProps> = () => null;
type ImageChromeProps = { nodeKey: string; imageSource: string; initialImagePath: string | null; title: string; alt: string; width?: number | 'inherit'; height?: number | 'inherit' };

/** What we draw beside each image MDXEditor renders, in place of its image
 * toolbar: the resize handles, Edit to open its file as a document, then
 * MDXEditor's own buttons. All of it through the image's own
 * editor: the root's, or a table cell's. */
function ImageChrome(props: ImageChromeProps) {
  const iconFor = useCellValue(iconComponentFor$);
  const ref = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<LexicalEditor | null>(null);
  useEffect(() => setEditor(getNearestEditorFromDOMNode(ref.current)), []);
  const src = editor && nodeSource(editor, props.nodeKey);
  const path = openableImage(src === null ? null : imagePath(src));
  // The images list follows the root editor's own image nodes; a table cell's,
  // whose editor comes and goes with its table, it follows from here.
  useEffect(() => {
    if (!editor || editor === store.editor) return;
    refreshImages();
    return refreshImages;
  }, [editor, props.imageSource]);
  useEffect(() => editor && editor !== store.editor ? handOffImageEdits(editor, props.nodeKey) : undefined, [editor, props.nodeKey]);
  const sized = typeof props.width === 'number' || typeof props.height === 'number';
  // An image with no width of its own, such as an SVG with only a `viewBox`,
  // loads but collapses to nothing in its inline-block wrapper (Chrome and
  // WebKit alike): it fills the column, as GitHub shows it.
  useEffect(() => {
    const wrapper = ref.current?.parentElement, img = wrapper?.querySelector('img');
    if (!wrapper || !img || sized) return;
    const fill = () => { if (img.naturalWidth && !img.getBoundingClientRect().width) wrapper.dataset.fillColumn = ''; };
    if (img.complete) fill();
    img.addEventListener('load', fill);
    return () => { img.removeEventListener('load', fill); delete wrapper.dataset.fillColumn; };
  }, [props.imageSource, sized]);
  // `MarkdownNavigation` opens it on double-click and offers its context menu.
  useEffect(() => {
    const wrapper = ref.current?.parentElement;
    if (!wrapper || !path) return;
    wrapper.dataset.documentImage = pathRoute(path);
    return () => { delete wrapper.dataset.documentImage; };
  }, [path]);
  return (
    <>
      <ImageResizeHandles editor={editor} nodeKey={props.nodeKey} keepHeight={typeof props.height === 'number'} />
      <div ref={ref} className="md-image-toolbar">
        {path && <button type="button" className="md-image-edit" data-tip={`${openVerb(path) === 'Edit' ? 'Open in the image editor' : 'Open this image'} [double-click]`} onClick={() => editImage(path)}>{iconFor('edit')}</button>}
        <DefaultImageToolbar {...props} />
      </div>
    </>
  );
}

/** The width each uploaded image's node is inserted at, by the source
 * `upload` answered, until its insertion takes it. */
const uploadedWidths = new Map<string, number>();

/** MDXEditor saves every line break as a newline in text, which Markdown
 * reads as a soft break, so a hard break would render as a space; this saves
 * it as a break. Outranks MDXEditor's own. */
const lineBreakVisitor: LexicalVisitor = {
  priority: 1,
  testLexicalNode: $isLineBreakNode,
  visitLexicalNode({ lexicalNode, mdastParent, actions }) {
    // Two in a row are MDXEditor's paragraph boundary inside a list item, and a
    // break that ends its block would save as a literal backslash.
    const paired = $isLineBreakNode(lexicalNode.getNextSibling()) || $isLineBreakNode(lexicalNode.getPreviousSibling());
    actions.appendToParent(mdastParent, paired || lexicalNode.getNextSibling() === null ? { type: 'text', value: '\n' } : { type: 'break' });
  },
};

const capture = realmPlugin({
  init(r) {
    realm = r;
    r.pub(addExportVisitor$, lineBreakVisitor);
    r.pub(addTableCellEditorChild$, CellEdits);
    // While the document is clean, source mode shows the file itself, so a
    // source edit saves the file plus that edit. Leaving it, the rich editor
    // imports that text again; its reformatting is not an edit.
    r.sub(viewMode$, schedulePosition);
    r.sub(viewMode$, mode => {
      if (session.dirty()) return;
      if (mode === 'source' && loadedText !== null) {
        const muted = r.getValue(muteChange$);
        r.pub(muteChange$, true);
        try { r.pub(markdownSourceEditorValue$, loadedText); } finally { r.pub(muteChange$, muted); }
        session.rebase();
      } else if (mode === 'rich-text') {
        // Joins the import's update, so it runs once that export has landed.
        r.getValue(rootEditor$)?.update(() => {}, { onUpdate: () => session.rebase() });
      }
    });
    const toolbar = r.getValue(editImageToolbarComponent$) as ComponentType<ImageChromeProps>;
    if (toolbar !== ImageChrome) DefaultImageToolbar = toolbar;
    // Ahead of MDXEditor's own handler, which creates the node from the payload,
    // so the width comes in the update that inserts it, and one undo removes both.
    r.pub(createActiveEditorSubscription$, editor => editor.registerCommand(INSERT_IMAGE_COMMAND, payload => {
      const width = uploadedWidths.get(payload.src);
      if (width !== undefined) { uploadedWidths.delete(payload.src); payload.width ??= width; }
      return false;
    }, COMMAND_PRIORITY_HIGH));
  },
  postInit(r) {
    const editor = r.getValue(rootEditor$);
    if (!editor) return;
    // Only image nodes change the list, so typing does not walk the document.
    editor.registerMutationListener(ImageNode, refreshImages, { skipInitialization: true });
    update({ editor, images: imageSources(editor) });
  },
});

/** Sends a pasted or dropped image's bytes; the server names the new file,
 * and gives the width a PNG or JPEG whose header records a scale is inserted
 * at, so the document shows it at that size everywhere. */
async function upload(file: File): Promise<string> {
  try {
    const response = await checked(await fetch('image', { method: 'POST', headers: { 'Content-Type': file.type }, body: file }));
    const { name, width }: { name: string; width: number | null } = await response.json();
    if (width !== null) uploadedWidths.set(name, width);
    return name;
  } catch (reason) { session.fail(reason); throw reason; }
}

function Controls() {
  const { doc, panel, images } = usePage();
  return (
    <div className="controls">
      <span className="state" role="status">{stateLabel(doc)}</span>
      <button type="button" aria-pressed={panel} data-tip="List and rename this document's images" onClick={() => update({ panel: !panel })}>Images{images.length ? ` (${images.length})` : ''}</button>
      <button type="button" data-tip="Reload from disk" onClick={() => void session.reload()}>Reload</button>
      <SaveButton className="save" state={doc} onSave={() => void session.save()} />
    </div>
  );
}

function Toolbar() {
  return (
    <>
      <DiffSourceToggleWrapper options={['rich-text', 'source']}>
        <UndoRedo /><Separator />
        <BlockTypeSelect /><BoldItalicUnderlineToggles options={['Bold', 'Italic']} /><CodeToggle /><Separator />
        <ListsToggle /><CreateLink /><InsertTable /><InsertCodeBlock /><InsertThematicBreak />
      </DiffSourceToggleWrapper>
      <Controls />
    </>
  );
}

// Stable `tok-*` classes on code tokens, colored per theme in markdown.css.
const tokenClasses = [syntaxHighlighting(classHighlighter)];

// `imagePlugin` types `EditImageToolbar` without the props it passes.
// `capture()` comes before `imagePlugin()`, so it reads MDXEditor's own image toolbar first.
const plugins = [
  capture(), markdownSafetyPlugin(), commentsPlugin(),
  // No auto-linking: its transform runs after the load's normalizing export,
  // so it would turn every bare URL, inline code included, into an unsaved edit.
  headingsPlugin(), listsPlugin(), quotePlugin(), thematicBreakPlugin(), linkPlugin({ disableAutoLink: true }), linkDialogPlugin({ onClickLinkCallback: href => {
    if (isWebLink(href)) { window.open(href, '_blank', 'noopener,noreferrer'); return; }
    followLink(href);
  } }),
  // Unpadded tables: padding to aligned columns rewrites every row of a table when one cell changes.
  tablePlugin({ tablePipeAlign: false }), frontmatterPlugin(), markdownShortcutPlugin(),
  imagePlugin({ imageUploadHandler: upload, imagePreviewHandler: async src => imageUrl(src, loads), disableImageResize: true, allowSetImageDimensions: true, EditImageToolbar: ImageChrome as FC }),
  codeBlockPlugin({ defaultCodeBlockLanguage: '', codeBlockEditorDescriptors: [mermaidDescriptor] }),
  codeMirrorPlugin({ codeBlockLanguages: {
    '': 'Plain text', sh: 'Shell', bash: 'Bash', js: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', tsx: 'TSX', json: 'JSON',
    css: 'CSS', html: 'HTML', py: 'Python', rust: 'Rust', go: 'Go', java: 'Java', c: 'C', cpp: 'C++', sql: 'SQL', yaml: 'YAML',
    toml: 'TOML', diff: 'Diff', md: 'Markdown', mermaid: 'Mermaid',
  }, codeMirrorExtensions: tokenClasses }),
  diffSourcePlugin({ viewMode: 'rich-text', codeMirrorExtensions: tokenClasses }),
  toolbarPlugin({ toolbarContents: Toolbar }),
];

// The editor's own reformatting of loaded text is not an edit.
const onEditorChange: MDXEditorProps['onChange'] = (_, normalize) => { if (normalize) session.rebase(); else session.changed(); };
const onEditorError: MDXEditorProps['onError'] = ({ error: reason }) => {
  // MDXEditor clears its normalize flag only in a rich-text export, which a
  // parse error suppresses, so every later source edit would arrive as normalization.
  realm?.pub(initialMarkdownNormalize$, false);
  realm?.pub(viewMode$, 'source');
  session.fail(`Showing source: the rich editor cannot parse this file (${reason}).`);
};

/** The rich editor; it follows only the theme, so page state changes leave it be. */
function Editor({ markdown }: { markdown: string }) {
  const theme = useSyncExternalStore(subscribeTheme, pageTheme);
  const style = useMemo(() => markdownFormat(markdown), [markdown]);
  return (
    <MDXEditor ref={editorRef} markdown={markdown} plugins={plugins} toMarkdownOptions={style}
      className={theme.dark ? 'dark-theme' : 'light-theme'} contentEditableClassName="prose" spellCheck
      onChange={onEditorChange} onError={onEditorError} />
  );
}

function ErrorBanner() {
  const { error } = usePage();
  return error ? <div className="error" role="alert">{error}</div> : null;
}

/** The images panel, hung in the editor's content box: under the toolbar
 * however it wraps, and under an error. */
function Panel({ editor }: { editor: LexicalEditor }) {
  const { images } = usePage();
  const content = editor.getRootElement()?.closest('.mdxeditor-diff-source-wrapper');
  return content ? createPortal(<ImagesPanel editor={editor} sources={images} generation={loads} onEdit={editImage} />, content) : null;
}

function Page({ markdown }: { markdown: string }) {
  // Only the panel's editor, so other page state changes leave the editor be.
  const panel = useSyncExternalStore(changes.subscribe, () => store.panel ? store.editor : null);
  return <><ErrorBanner /><Editor markdown={markdown} />{panel && <Panel editor={panel} />}<MarkdownNavigation follow={followLink} edit={editLink} /></>;
}

installTooltips();
const root = createRoot(document.getElementById('root')!);
// Until a load mounts the Page, so a failed first load still shows its error.
root.render(<ErrorBanner />);
void session.load().then(restore);
