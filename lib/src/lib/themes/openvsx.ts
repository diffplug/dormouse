/**
 * Runtime OpenVSX theme installer.
 *
 * Searches for theme extensions, downloads VSIX files, extracts theme
 * JSONs in the browser, and converts them to DormouseTheme objects.
 *
 * fflate and jsonc-parser are dynamically imported — they are only needed when
 * the user actually installs a theme, so they stay out of the initial bundle.
 */

import type { DormouseTheme } from './types.ts';
import { convertVscodeThemeColors, uiThemeToType } from './convert.ts';

const OPENVSX_API = 'https://open-vsx.org/api';

export interface OpenVSXSearchResult {
  extensions: OpenVSXExtension[];
  totalSize: number;
  offset: number;
}

export interface OpenVSXExtension {
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  averageRating?: number;
  downloadCount: number;
  files?: { icon?: string };
}

export async function searchThemes(
  query: string,
  offset = 0,
  size = 20,
): Promise<OpenVSXSearchResult> {
  const params = new URLSearchParams({
    category: 'Themes',
    query,
    size: String(size),
    offset: String(offset),
    sortBy: 'relevance',
    sortOrder: 'desc',
  });
  const res = await fetch(`${OPENVSX_API}/-/search?${params}`);
  if (!res.ok) throw new Error(`OpenVSX search failed: ${res.status}`);
  return res.json();
}

/** The `/latest` metadata fields the importers read. */
export interface OpenVSXExtensionMeta {
  version: string;
  displayName?: string;
  license?: string;
  homepage?: string;
  repository?: string;
  publishedBy?: { loginName?: string };
  files?: { download?: string };
}

/** Fetch an extension's `/latest` metadata and its unzipped VSIX entries. */
export async function downloadExtension(
  namespace: string,
  name: string,
): Promise<{ meta: OpenVSXExtensionMeta; entries: Record<string, Uint8Array> }> {
  const metaRes = await fetch(`${OPENVSX_API}/${namespace}/${name}/latest`);
  if (!metaRes.ok) throw new Error(`OpenVSX metadata failed: ${metaRes.status}`);
  const meta: OpenVSXExtensionMeta = await metaRes.json();

  const downloadUrl = meta.files?.download;
  if (!downloadUrl) throw new Error(`No download URL for ${namespace}/${name}`);

  const vsixRes = await fetch(downloadUrl);
  if (!vsixRes.ok) throw new Error(`VSIX download failed: ${vsixRes.status}`);
  const { unzipSync } = await import('fflate');
  return { meta, entries: unzipSync(new Uint8Array(await vsixRes.arrayBuffer())) };
}

/**
 * Convert every theme a VSIX contributes to a DormouseTheme. A theme file the
 * manifest names but the VSIX lacks is skipped and its path returned in
 * `missing`, for the caller to tolerate or reject.
 */
export async function vsixThemes(
  entries: Record<string, Uint8Array>,
  namespace: string,
  name: string,
  origin: DormouseTheme['origin'],
): Promise<{ themes: DormouseTheme[]; missing: string[] }> {
  const decode = (path: string) => {
    const data = entries[`extension/${path}`];
    return data && new TextDecoder().decode(data);
  };
  const pkgText = decode('package.json');
  if (!pkgText) throw new Error('No package.json in VSIX');
  const themeContribs: Array<{ label: string; uiTheme?: string; path: string }> =
    JSON.parse(pkgText).contributes?.themes ?? [];

  // Resolve %key% nls placeholders from package.nls.json if present.
  let nls: Record<string, string | { message?: string }> = {};
  const nlsText = decode('package.nls.json');
  if (nlsText) {
    try {
      nls = JSON.parse(nlsText);
    } catch {
      // Ignore malformed nls; placeholders pass through.
    }
  }
  const resolveNls = (s: string): string =>
    s.replace(/^%([^%]+)%$/, (_, k) => {
      const v = nls[k];
      if (typeof v === 'string') return v;
      if (v && typeof v === 'object' && typeof v.message === 'string') return v.message;
      return `%${k}%`;
    });

  const { parse: parseJsonc } = await import('jsonc-parser');

  /** A theme file's colors over those of the file its `include` names, relative to
   *  it, as VS Code builds them; an include that is missing or cycles adds none. */
  const includedColors = (path: string, json: { include?: unknown; colors?: Record<string, string> }, seen = new Set([path])): Record<string, string> => {
    let base: Record<string, string> = {};
    if (typeof json.include === 'string') {
      const parts = path.split('/').slice(0, -1);
      for (const part of json.include.split('/')) {
        if (part === '..') parts.pop();
        else if (part !== '.' && part !== '') parts.push(part);
      }
      const included = parts.join('/');
      const text = seen.has(included) ? undefined : decode(included);
      if (text) base = includedColors(included, parseJsonc(text) ?? {}, seen.add(included));
    }
    return { ...base, ...json.colors };
  };

  const themes: DormouseTheme[] = [];
  const missing: string[] = [];
  for (const contrib of themeContribs) {
    const themePath = contrib.path.replace(/^\.\//, '');
    const themeText = decode(themePath);
    if (!themeText) {
      missing.push(themePath);
      continue;
    }

    const label = resolveNls(contrib.label);
    const themeJson = parseJsonc(themeText);
    const colors = includedColors(themePath, themeJson);
    const type = contrib.uiTheme ? uiThemeToType(contrib.uiTheme) : themeJson.type === 'light' || themeJson.type === 'hcLight' ? 'light' : 'dark';

    themes.push({
      id: `${namespace}.${name}.${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
      label,
      type,
      swatch: colors['editor.background'] ?? (type === 'light' ? '#ffffff' : '#1e1e1e'),
      accent: colors['focusBorder'] ?? (type === 'light' ? '#0090f1' : '#007fd4'),
      vars: convertVscodeThemeColors(colors),
      origin: { ...origin },
    });
  }

  return { themes, missing };
}

/**
 * Download a theme extension from OpenVSX and return all theme variants
 * as DormouseTheme objects ready for installation.
 */
export async function fetchExtensionThemes(
  namespace: string,
  name: string,
): Promise<DormouseTheme[]> {
  const { entries } = await downloadExtension(namespace, name);
  const origin = {
    kind: 'installed' as const,
    extensionId: `${namespace}/${name}`,
    installedAt: new Date().toISOString(),
  };
  return (await vsixThemes(entries, namespace, name, origin)).themes;
}
