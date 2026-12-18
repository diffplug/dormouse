import { basename, relative, sep } from 'node:path';
import { localRealpath } from 'dor-lib-common/local-path';
// Bundled: the `engines.vscode` floor's extension host runs Node 20.14, which
// predates `path.matchesGlob`.
import picomatch from 'picomatch';
import type { OpenHandlersRequest, OpenHandlersResponse } from 'dor/commands/types';
import type { ToolLookupResult } from '../lib/platform/tool-types';
import { FOLDER_MATCH_SUFFIX, builtinHandler } from '@dor-tools/suite/file-viewer-format';
import { builtinOpenResult, noUserToolMessage, offerBuiltins } from '../lib/tool-open-builtin';
import { resolveLocalToolTarget } from './tool-input';
import { readUserToolFile, resolveUserTool, type UserToolFile } from './tool-user-config';

interface OpenRequest { target: string; cwd: string; tool?: string; preview?: boolean }

/** Dispatch is entirely user-owned. Never discover a project file here, even
 * when its Tool name shadows the rule's selected user Tool. */
export async function resolveOpenTool(request: OpenRequest, path: string): Promise<ToolLookupResult> {
  const { path: target, directory } = await resolveLocalToolTarget(request.target, request.cwd);
  const file = await readUserToolFile(path);
  // An explicit handler outranks every rule, so none is matched.
  const name = request.tool ?? (await openCandidates(request, file, target, directory)).keys().next().value;
  // The built-in viewers run no user entry, but the user file was still
  // parsed to get here — its lint warnings are the user's to see.
  const builtin = builtinOpenResult(request, name, target, directory, path, file ? [...file.warnings] : []);
  if (builtin) return builtin;
  // Selected, a broken import fails the open: never another handler.
  const broken = name && file?.broken.get(name);
  if (broken) return { status: 'error', message: broken.message };
  const entry = name && file?.tools.get(name);
  if (!file || !entry) return { status: 'error', message: noUserToolMessage(request, path) };
  // Only an import reaches here with a string run: the parser refuses a rule
  // naming a declared one.
  if (!request.tool && typeof entry.run === 'string') {
    return { status: 'error', message: `${path}: open rule for '${entry.name}' needs an argument-list run to receive the path, and ${entry.path} declares a string` };
  }
  const resolved = await resolveUserTool(file, entry, request.cwd, [target]);
  return resolved.status === 'ok' ? { ...resolved, target } : resolved;
}

/** What could open `request.target`, for a person choosing (`docs/specs/dor-tool.md`
 * -> Choosing a file); the first is what `dor open` selects. */
export async function listOpenHandlers(request: OpenHandlersRequest, path: string): Promise<OpenHandlersResponse> {
  const { path: target, directory } = await resolveLocalToolTarget(request.target, request.cwd);
  const file = await readUserToolFile(path);
  const candidates = await openCandidates(request, file, target, directory);
  const handlers = Array.from(candidates, ([tool, reason]) => {
    const builtin = builtinHandler('tool', tool);
    const run = file?.tools.get(tool)?.run;
    const description = builtin ? builtin.describe(target) : typeof run === 'string' ? run : (run ?? []).join(' ');
    return { tool, description, reason };
  });
  return { handlers, config: path };
}

/**
 * The handlers for `target` in selection order, each once: the first matching
 * rule's handler (its `preview` for a preview), then each later matching rule's
 * `tool` and `preview`, then the built-ins offered for it. A rule's built-in is
 * kept even where it cannot open the target, so selecting it reports why.
 */
async function openCandidates(
  request: OpenRequest, file: UserToolFile | null, target: string, directory: boolean,
): Promise<Map<string, string>> {
  const candidates = new Map<string, string>();
  const offer = (tool: string, reason: string) => { if (!candidates.has(tool)) candidates.set(tool, reason); };
  const rules = file?.open ?? [];
  if (rules.length) {
    // Canonical like the target: a logical CWD under a symlink would put `../`
    // hops into every relative path, and slash patterns would miss files in it.
    const relativeBase = await localRealpath(request.cwd).then(local => local.path, () => request.cwd);
    const suffix = directory ? FOLDER_MATCH_SUFFIX : '';
    const relativePath = relative(relativeBase, target).split(sep).join('/') + suffix;
    const canonicalPath = target.split(sep).join('/') + suffix;
    const name = basename(target) + suffix;
    rules.forEach((rule, index) => {
      if (rule.match.endsWith(FOLDER_MATCH_SUFFIX) !== directory) return;
      const matches = picomatch(rule.match, { windows: false });
      if (rule.match.includes('/') ? !matches(relativePath) && !matches(canonicalPath) : !matches(name)) return;
      const where = `open rule ${index + 1}, '${rule.match}'`;
      if (!candidates.size && request.preview && rule.preview) offer(rule.preview, `preview handler of ${where}`);
      offer(rule.tool, where);
      if (rule.preview) offer(rule.preview, `preview handler of ${where}`);
    });
  }
  offerBuiltins(candidates, target, directory);
  return candidates;
}
