/**
 * The stdio server's input, kept open after the client closes stdin (v1.51.9).
 *
 * A client may close stdin while a call is still running. Version 1 of the MCP
 * library answered that call, and the process then ended by itself. Version 2
 * closes the connection when its input ends: the write still happens at the
 * API, but its answer is lost. So the transport reads from a stream that never
 * ends. Nothing here keeps the process alive: it ends by itself once the
 * running calls are answered.
 */
import { PassThrough, type Readable } from 'node:stream';

/**
 * How long running calls may go on after the client has closed stdin or the
 * transport has closed. The library's clients give up on a request after 60
 * seconds.
 */
export const DRAIN_LIMIT_MS = 60_000;

export interface HeldStdin {
  /** What the transport reads: `stdin`, without its end. */
  input: Readable;
  /** Stop reading `stdin`, so it no longer keeps the process alive: for when the transport closes. */
  release: () => void;
}

/** Hold `stdin` open for the transport; `giveUp` runs once if calls still run `limitMs` after the client left. */
export function holdStdin(
  stdin: Readable,
  giveUp: () => void,
  limitMs: number = DRAIN_LIMIT_MS,
): HeldStdin {
  const input = new PassThrough();
  let limit: NodeJS.Timeout | undefined;
  const startLimit = () => {
    // Unreferenced: the limit itself never delays the end of the process
    limit ??= setTimeout(giveUp, limitMs).unref();
  };
  stdin.once('end', startLimit);
  stdin.once('close', startLimit);
  // `pipe` handles no source error, and an unhandled one would crash the process
  stdin.on('error', startLimit);
  stdin.pipe(input, { end: false });
  return {
    input,
    release: () => {
      stdin.unpipe(input); // pauses stdin: it has no other reader
      startLimit();
    },
  };
}
