import { saveFileOperations, type SaveFileOperations } from '@dor-tools/scaffold/server';
import { readEditable, replaceEditable } from './editable-file.js';
import type { EditorStore } from './editor-routes.js';
import { createImage, locateImage, renameImage } from './markdown-images.js';

/** The local filesystem as the file viewer's `EditorStore`: the opened
 * document and the images under its folder `root`. */
export function editorStore(root: string, operations: SaveFileOperations = saveFileOperations): EditorStore {
  return {
    read: readEditable,
    replace: (file, version, bound, encode) => replaceEditable(file, version, bound, encode, operations),
    create: (name, bytes) => createImage(root, name, bytes),
    rename: (from, to) => renameImage(root, from, to),
    locate: path => locateImage(root, path),
  };
}
