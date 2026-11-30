// What a page must carry through a provider's sign-in rides this tab's
// storage, stamped, for a little while; blocked storage keeps nothing.

export function keep(key: string, value: object) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...value, at: Date.now() }));
  } catch {
    // Storage blocked: the sign-in returns without it.
  }
}

export function forget(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Nothing was kept.
  }
}

/** What `keep` stored under `key`, while younger than `ttlMs`; older is forgotten. */
export function kept(key: string, ttlMs: number): Record<string, unknown> | null {
  let value: Record<string, unknown> | null;
  try {
    value = JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
  const age = typeof value?.at === "number" ? Date.now() - value.at : Infinity;
  if (age >= 0 && age < ttlMs) return value;
  forget(key);
  return null;
}
