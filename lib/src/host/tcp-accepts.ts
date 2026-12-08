import { connect } from 'node:net';

/** Whether a TCP connection to `host:port` opens within `timeoutMs`; it is closed at once. Never rejects. */
export function tcpAccepts(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const settle = (accepted: boolean) => { socket.destroy(); resolve(accepted); };
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
    socket.setTimeout(timeoutMs, () => settle(false));
  });
}
