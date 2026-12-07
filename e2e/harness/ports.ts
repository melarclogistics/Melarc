import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';

/**
 * The ports a stack is given: below every system's range of ephemeral ports (Linux 32768 to 60999, Windows and macOS 49152 to 65535). A system
 * hands its ephemeral ports to outgoing connections too, so a port it picked and gave back could be taken by any connection made before the
 * process that was to bind it did (the hosted unit job of 7 December 2026: `EADDRINUSE 127.0.0.1:41313`). No connection is given a port here.
 */
const LOWEST = 20_000;
const HIGHEST = 29_999;
const TRIES = 50;

/** The ports this process has handed out: none is handed out twice, so two stacks of one run never share one. */
const handedOut = new Set<number>();

/**
 * A port on this machine that nothing is listening on, from the range above. It is checked by listening on it and released before it is
 * returned: another process doing the same could still take it in the gap, which a random choice among ten thousand ports makes rare, and a
 * stack that fails to bind says so. A port the system refuses (in use, or reserved, as Windows reserves blocks of ports) is passed over.
 */
export async function freePort(): Promise<number> {
  for (let tried = 0; tried < TRIES; tried += 1) {
    const port = randomInt(LOWEST, HIGHEST + 1);
    if (handedOut.has(port) || !(await canListen(port))) continue;
    handedOut.add(port);
    return port;
  }
  throw new Error(
    `No free port between ${String(LOWEST)} and ${String(HIGHEST)} after ${String(TRIES)} tries.`,
  );
}

async function canListen(port: number): Promise<boolean> {
  const server = createServer();
  try {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } catch {
    return false;
  }
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return true;
}
