import {
  coerceThemeKind,
  RESOLUTION_RULES,
  RESOLVABLE_VSCODE_VAR_NAMES,
  registryDefaultValue,
  type VscodeThemeKind,
} from './vscode-color-registry.ts';

export type { VscodeThemeKind } from './vscode-color-registry.ts';
export { RESOLVABLE_VSCODE_VAR_NAMES } from './vscode-color-registry.ts';

type StyleDeclaration = Pick<CSSStyleDeclaration, 'getPropertyValue' | 'setProperty' | 'removeProperty'>;

export type VscodeThemeVarTraceOrigin = 'provided' | 'registry-default' | 'fallback' | 'unresolved';

export interface VscodeThemeVarTrace {
  name: string;
  providedValue: string | null;
  registryDefault: string | null;
  fallbackPath: readonly string[];
  fallbackSource: string | null;
  fallbackValue: string | null;
  resolvedValue: string | null;
  origin: VscodeThemeVarTraceOrigin;
}

export interface VscodeThemeResolverTrace {
  themeKind: VscodeThemeKind;
  vars: Record<string, string>;
  traces: VscodeThemeVarTrace[];
}

export function normalized(value: string | null | undefined): string {
  return value?.trim() ?? '';
}

function read(vars: Record<string, string>, name: string): string {
  return normalized(vars[name]);
}

export function inferVscodeThemeKind(): VscodeThemeKind {
  if (typeof document === 'undefined') return 'dark';

  const body = document.body;
  const root = document.documentElement;
  const has = (className: string) => body.classList.contains(className) || root.classList.contains(className);

  if (has('vscode-high-contrast-light')) return 'hcLight';
  if (has('vscode-high-contrast') || has('vscode-high-contrast-dark')) return has('vscode-light') ? 'hcLight' : 'hcDark';
  return has('vscode-light') ? 'light' : 'dark';
}

function resolveInRegistryOrder(
  vars: Record<string, string>,
  themeKind: VscodeThemeKind,
  traces?: VscodeThemeVarTrace[],
): Record<string, string> {
  const complete = { ...vars };
  for (const { name, nullFallback } of RESOLUTION_RULES) {
    const providedValue = read(vars, name) || null;
    const registryDefault = registryDefaultValue(name, themeKind);
    let fallbackSource: string | null = null;
    let fallbackValue: string | null = null;
    if (!providedValue && !registryDefault && nullFallback) {
      if (nullFallback.kind === 'literal') {
        fallbackSource = fallbackValue = nullFallback.value;
      } else {
        for (const source of nullFallback.names) {
          const value = read(complete, source);
          if (!value) continue;
          fallbackSource = source;
          fallbackValue = value;
          break;
        }
      }
    }
    const resolvedValue = providedValue ?? registryDefault ?? fallbackValue;
    if (resolvedValue) complete[name] = resolvedValue;
    traces?.push({
      name, providedValue, registryDefault,
      fallbackPath: nullFallback?.kind === 'literal' ? [nullFallback.value] : nullFallback?.names ?? [],
      fallbackSource, fallbackValue, resolvedValue,
      origin: providedValue ? 'provided' : registryDefault ? 'registry-default' : fallbackValue ? 'fallback' : 'unresolved',
    });
  }
  return complete;
}

export function completeThemeVars(
  vars: Record<string, string>,
  themeKind: VscodeThemeKind | 'dark' | 'light',
): Record<string, string> {
  return resolveInRegistryOrder(vars, coerceThemeKind(themeKind));
}

export function traceThemeVars(
  vars: Record<string, string>,
  themeKind: VscodeThemeKind | 'dark' | 'light',
): VscodeThemeResolverTrace {
  const kind = coerceThemeKind(themeKind);
  const traces: VscodeThemeVarTrace[] = [];
  return { themeKind: kind, vars: resolveInRegistryOrder(vars, kind, traces), traces };
}

export function resolveMissingVscodeThemeVars(
  vars: Record<string, string>,
  themeKind: VscodeThemeKind | 'dark' | 'light',
): Record<string, string> {
  const complete = completeThemeVars(vars, themeKind);
  const missing: Record<string, string> = {};

  for (const name of RESOLVABLE_VSCODE_VAR_NAMES) {
    if (!read(vars, name) && read(complete, name)) {
      missing[name] = complete[name];
    }
  }

  return missing;
}

export function reconcileMaterializedVars(
  style: StyleDeclaration,
  previous: ReadonlyMap<string, string>,
  desired: Record<string, string>,
): Map<string, string> {
  for (const [name, value] of previous) {
    if (desired[name] !== undefined) continue;
    if (normalized(style.getPropertyValue(name)) === value) {
      style.removeProperty(name);
    }
  }

  const next = new Map<string, string>();
  for (const [name, value] of Object.entries(desired)) {
    if (normalized(style.getPropertyValue(name)) !== value) {
      style.setProperty(name, value);
    }
    next.set(name, value);
  }

  return next;
}
