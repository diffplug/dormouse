import { connect } from 'node:net';

/** Whether a TCP connection to `host:port` opens within `timeoutMs`; it is closed at once. Never rejects. */
export function tcpAccepts(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const settle = (accepted: boolean) => { socket.destroy(); resolve(accepted); };
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
    // After an event-loop stall past `timeoutMs`, the timeout runs in the
    // timers phase, ahead of the poll phase that reports a connect completed
    // meanwhile: give that one turn, or a live port reads as dead.
    socket.setTimeout(timeoutMs, () => setImmediate(() => settle(false)));
  });
}
