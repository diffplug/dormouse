import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { startFileViewer } from '../dist/file-viewer.js';
import { JSDOM } from 'jsdom';
import { keydown, load } from './bundle.mjs';

const { imagePath, imageUrl, localImagePath, openableImage, openVerb, renamedSource, renameKey, svgStatesWidth } = await load('../viewer/images-panel.tsx', { platform: 'node' });

// The parser and serializer versions the installed editor saves with.
const editor = createRequire(createRequire(new URL('../viewer/markdown.tsx', import.meta.url)).resolve('@mdxeditor/editor'));
const dependency = name => import(pathToFileURL(editor.resolve(name)).href);
const { fromMarkdown } = await dependency('mdast-util-from-markdown');
const { toMarkdown } = await dependency('mdast-util-to-markdown');
const { markdownFormat } = await load('../viewer/markdown-format.ts');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108020000009077' + '53de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex');

function rename(viewer, from, to) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: viewer.port, path: viewer.path.replace(/view$/, 'rename'), method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${viewer.port}` },
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(JSON.stringify({ from, to }));
  });
}

test('PNG and JPEG open to edit and SVG to view; an SVG fills the column unless its root states an absolute width', () => {
  assert.deepEqual(['a.png', 'b/c.JPG', 'd.svg', 'e.gif', null].map(openableImage), [true, true, true, false, false]);
  assert.deepEqual(['img/a.png', '/docs/a%20b.png?x', 'C:\\docs\\a.png', '../a.png', '//host/a.png', 'https://x.test/a.png'].map(imagePath),
    ['img/a.png', '/docs/a b.png', 'C:\\docs\\a.png', null, null, null]);
  assert.equal(renamedSource('C:\\docs\\a.png', 'b.png', 'C:\\docs\\b.png'), 'C:\\docs\\b.png');
  assert.deepEqual(['a.png', 'd.svg'].map(openVerb), ['Edit', 'Open']);
  globalThis.DOMParser = new JSDOM().window.DOMParser;
  try {
    assert.deepEqual([
      '<svg viewBox="0 0 4 3"/>', '<svg width="100%"/>', '<svg width=" 40 "/>', '<svg width="4em"/>',
      '<?xml version="1.0"?><!-- <svg width="9"> --><svg viewBox="0 0 1 1"><svg width="9"/></svg>',
    ].map(svgStatesWidth), [false, false, true, true, false]);
  } finally { delete globalThis.DOMParser; }
});

test('an absolute image path displays through the image-at route; a URL or network path stays as written', () => {
  assert.deepEqual(['img/a b.png', '/Users/me/docs/a%20b.png?x#y', 'C:\\docs\\a.png', 'C:/docs/a.png', '//host/share/a.png', 'https://x.test/a.png'].map(src => imageUrl(src, 3)), [
    'images/img/a%20b.png?v=3', 'image-at?path=%2FUsers%2Fme%2Fdocs%2Fa%20b.png&v=3', 'image-at?path=C%3A%5Cdocs%5Ca.png&v=3',
    'image-at?path=C%3A%2Fdocs%2Fa.png&v=3', '//host/share/a.png', 'https://x.test/a.png',
  ]);
});

test('a renamed image is written as a link that reads back as its new file', { skip: process.platform === 'win32' }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dor-images-panel-')));
  try {
    await mkdir(join(root, 'img'));
    for (const [src, name, line] of [
      ['shot.png', 'Figure #1.png', '![a](Figure%20%231.png)'],
      ['./img/shot.png', 'why?.png', '![a](./img/why%3F.png)'],
      ['img/shot.png', '50% scale.png', '![a](img/50%25%20scale.png)'],
      ['shot.png', 'my shot.png', '![a](<my shot.png>)'],
      ['img/shot.png', 'shot (2).png', '![a](<img/shot (2).png>)'],
      ['img/a%20b.png', 'shot (2).png', '![a](img/shot%20\\(2\\).png)'],
      ['img/shot.png', 'plain.png', '![a](img/plain.png)'],
      // Named by absolute paths, which the server locates under the document's folder.
      [`${root}/img/shot.png`, 'shot (2).png', `![a](<${root}/img/shot (2).png>)`],
      [`${root}/img/a%20b.png`, 'plain.png', `![a](${root}/img/plain.png)`],
    ]) {
      const path = imagePath(src), folder = path.slice(0, path.lastIndexOf('/') + 1);
      for (const entry of await readdir(join(root, 'img'))) await rm(join(root, 'img', entry));
      await rm(join(root, 'shot.png'), { force: true });
      await writeFile(resolve(root, path), PNG);
      const doc = `# Doc\n\n![a](${src})\n`;
      await writeFile(join(root, 'doc.md'), doc);
      const viewer = await startFileViewer(join(root, 'doc.md'));
      try {
        assert.equal(await rename(viewer, path, folder + name), 200, name);
      } finally { await viewer.close(); }
      assert.ok((await readdir(resolve(root, folder || '.'))).includes(name), `${name} on disk`);

      const tree = fromMarkdown(doc);
      tree.children[1].children[0].url = renamedSource(src, name, folder + name);
      const saved = toMarkdown(tree, markdownFormat(doc));
      assert.equal(saved, doc.replace(`![a](${src})`, line), `${src} → ${name}`);
      assert.equal(imagePath(fromMarkdown(saved).children[1].children[0].url), folder + name, `${line} reads back`);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the rename field leaves an IME\'s Enter and Escape to the composition', () => {
  for (const composing of ['webkit', 'chromium']) for (const key of ['Enter', 'Escape']) {
    const done = [];
    renameKey(keydown(key, composing), () => done.push('commit'), () => done.push('revert'));
    assert.deepEqual(done, [], `${composing} ${key}`);
  }
  const done = [];
  renameKey(keydown('Enter'), () => done.push('commit'), () => done.push('revert'));
  renameKey(keydown('Escape'), () => done.push('commit'), () => done.push('revert'));
  assert.deepEqual(done, ['commit', 'revert']);
});

test('one image spelled several ways is one row, and a rename rewrites every spelling', async () => {
  const m = await load('./lexical-images.ts', { platform: 'node' });
  const editor = m.createEditor({ nodes: [m.ImageNode], onError: error => { throw error; } });
  const srcs = ['./shot.png', 'shot.png', 'img/a%20b.png', 'img/a b.png', './img/a b.png', 'other.png', 'https://example.test/shot.png'];
  editor.update(() => {
    const paragraph = m.$createParagraphNode();
    paragraph.append(...srcs.map(src => m.$createImageNode({ src, altText: '' })));
    m.$getRoot().append(paragraph);
  }, { discrete: true });
  assert.deepEqual(m.imageSources(editor), ['./shot.png', 'img/a%20b.png', 'other.png', 'https://example.test/shot.png']);

  m.renameImageSources(editor, 'shot.png', 'Figure #1.png');
  m.renameImageSources(editor, 'img/a b.png', 'img/c d.png');
  const after = editor.getEditorState().read(() => m.$getRoot().getFirstChild().getChildren().map(node => node.getSrc()));
  assert.deepEqual(after, ['./Figure%20%231.png', 'Figure%20%231.png', 'img/c%20d.png', 'img/c d.png', './img/c d.png', 'other.png', 'https://example.test/shot.png']);
});
