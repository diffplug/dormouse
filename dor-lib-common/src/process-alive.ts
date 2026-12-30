// Signal 0 probes a pid without delivering anything. The two answers differ
// only on EPERM: a process that exists but belongs to another user.

/** Whether a process with `pid` exists, another user's included. */
export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether `pid` is a live process this user may signal; another user's reads
 *  as gone, for a record only a process of this user's could have written. */
export function ownProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
