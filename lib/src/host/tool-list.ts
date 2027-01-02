/**
 * `dor tool --list` (`docs/specs/dor-tool.md` -> CLI): the Tools `dor tool
 * <name>` would resolve from a directory, each with the comment its author
 * wrote above it. Listing only reads configuration and executes no Tool, so a project needs no
 * grant to be listed; the answer reports whether it has one.
 */
import type { ResolvedToolListEntry, ToolListEntry, ToolListRequest, ToolListResponse } from 'dor/commands/types';
import type { ToolEntry } from './tool-registry';
import { loadProjectToolFile, projectGrant, type ToolTrustStore } from './tool-trust';
import { readUserToolFile } from './tool-user-config';

export async function listTools(
  request: ToolListRequest,
  options: { trust: ToolTrustStore; userPath: string },
): Promise<ToolListResponse> {
  const project = request.global ? null : await loadProjectToolFile(request.cwd, { userPath: options.userPath });
  const user = await readUserToolFile(options.userPath);
  const tools: ToolListEntry[] = [];
  if (project) for (const entry of project.file.tools.values()) tools.push(listEntry(entry, 'project'));
  // Keep file order even when an import is broken.
  if (user) for (const name of user.names) {
    const shadowed = project?.file.tools.has(name) ?? false;
    const broken = user.broken.get(name);
    if (broken) {
      tools.push({ name, scope: 'user', description: broken.description, shadowed, from: broken.path, broken: broken.reason });
    } else {
      const entry = user.tools.get(name)!;
      tools.push({ ...listEntry(entry, 'user'), shadowed, ...(entry.imported ? { from: entry.path } : {}) });
    }
  }
  return {
    project: project && { path: project.path, approved: (await projectGrant(project.dir, options.trust)).trusted },
    user: { path: options.userPath, found: user !== null },
    tools,
    warnings: [...(project?.file.warnings ?? []), ...(user?.warnings ?? [])],
  };
}

function listEntry(entry: ToolEntry, scope: ToolListEntry['scope']): ResolvedToolListEntry {
  return {
    name: entry.name,
    scope,
    run: typeof entry.run === 'string' ? entry.run : [...entry.run],
    render: entry.render,
    port: entry.port,
    keyed: entry.dedupeTemplate !== null,
    description: entry.description,
    shadowed: false,
    ...(entry.chats ? { chats: { owner: entry.chats.owner, run: [...entry.chats.run], ...(entry.chats.sessions ? { sessions: { ...entry.chats.sessions } } : {}) } } : {}),
  };
}
