import { expect, it } from 'vitest';
import type { ExtensionContext } from 'vscode';
import { resolveSelectedShell, setSelectedShell } from '../src/shell-selection';

const shells = [
  { name: 'PowerShell', path: 'pwsh.exe', args: [] },
  { name: 'Debian', path: 'wsl.exe', args: ['-d', 'Debian'] },
  { name: 'Ubuntu', path: 'wsl.exe', args: ['-d', 'Ubuntu'] },
];

function context() {
  const state = () => {
    const values = new Map<string, unknown>();
    return { get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } };
  };
  return { workspaceState: state(), globalState: state() } as unknown as ExtensionContext;
}

it('distinguishes saved WSL distributions and still reads path-only selections', async () => {
  const ctx = context();
  await ctx.workspaceState.update('dormouse.selectedShellPath', 'wsl.exe');
  expect(resolveSelectedShell(ctx, shells)).toBe(shells[1]);
  await setSelectedShell(ctx, shells[2], 'global');
  expect(ctx.workspaceState.get('dormouse.selectedShellPath')).toBeUndefined();
  expect(resolveSelectedShell(ctx, shells)).toBe(shells[2]);
  await setSelectedShell(ctx, shells[1], 'workspace');
  expect(resolveSelectedShell(ctx, [shells[2], shells[1]])).toBe(shells[1]);
});
