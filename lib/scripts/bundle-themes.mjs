#!/usr/bin/env node
/**
 * Download VSCode theme extensions from OpenVSX, extract theme JSONs,
 * and write lib/src/lib/themes/bundled.json and bundled-extensions.json.
 *
 * Usage: node scripts/bundle-themes.mjs
 *
 * Output is checked into git so builds don't require network access.
 */

import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// The workspace pins Node 24: native type stripping lets this build tool share
// the browser's OpenVSX importer.
import { downloadExtension, vsixThemes } from '../src/lib/themes/openvsx.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT = resolve(__dirname, '../src/lib/themes/bundled.json');
const OUTPUT_EXTENSIONS = resolve(__dirname, '../src/lib/themes/bundled-extensions.json');

/** Extensions to download from OpenVSX. */
const EXTENSIONS = [
  { namespace: 'vscode', name: 'theme-defaults' },
  { namespace: 'vscode', name: 'theme-monokai' },
  { namespace: 'vscode', name: 'theme-quietlight' },
  { namespace: 'vscode', name: 'theme-red' },
  { namespace: 'vscode', name: 'theme-kimbie-dark' },
  { namespace: 'vscode', name: 'theme-abyss' },
  { namespace: 'santoso-wijaya', name: 'helios-selene' },
];

// Excluded: legacy/classic variants, plus HC variants (our bg-only chrome
// renders flat in HC themes — see DESIGN.md → "The Bg-Only Chrome Rule").
const EXCLUDED_THEMES = new Set([
  'vscode.theme-defaults.dark',
  'vscode.theme-defaults.light',
  'vscode.theme-defaults.dark-modern',
  'vscode.theme-defaults.light-modern',
  'vscode.theme-defaults.dark-high-contrast',
  'vscode.theme-defaults.light-high-contrast',
]);

async function fetchExtensionThemes(namespace, name) {
  console.log(`Fetching ${namespace}/${name} from OpenVSX...`);
  const { meta, entries } = await downloadExtension(namespace, name);
  const { themes, missing } = await vsixThemes(entries, namespace, name, { kind: 'bundled' });
  if (missing.length) throw new Error(`Missing ${missing.join(', ')} in ${namespace}/${name} v${meta.version}`);
  console.log(`  Found ${themes.length} theme(s) in v${meta.version}.`);
  return {
    themes,
    extension: {
      // Join key back to bundled.json, whose ids are `<extensionId>.<slug>`.
      // Pinned by bundled-extensions.test.ts; not shown on the website.
      extensionId: `${namespace}.${name}`,
      name: meta.displayName ?? `${namespace}/${name}`,
      version: meta.version,
      license: meta.license ?? null,
      author: meta.publishedBy?.loginName ?? null,
      homepage: meta.homepage ?? meta.repository ?? null,
    },
  };
}

async function main() {
  const allThemes = [];
  const allExtensions = [];

  for (const ext of EXTENSIONS) {
    const { themes, extension } = await fetchExtensionThemes(ext.namespace, ext.name);
    allThemes.push(...themes.filter(t => !EXCLUDED_THEMES.has(t.id)));
    allExtensions.push(extension);
  }

  console.log(`\nWriting ${allThemes.length} themes to ${OUTPUT}`);
  writeFileSync(OUTPUT, JSON.stringify(allThemes, null, 2) + '\n');

  console.log(`Writing ${allExtensions.length} extensions to ${OUTPUT_EXTENSIONS}`);
  writeFileSync(OUTPUT_EXTENSIONS, JSON.stringify(allExtensions, null, 2) + '\n');
  console.log('Done.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
