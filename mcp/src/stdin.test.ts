/**
 * The stdio server's held input (v1.51.9), and the whole process: a call
 * still running when the client closes stdin is answered, and the process
 * then ends by itself.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRAIN_LIMIT_MS, holdStdin } from './stdin';

/** Let the streams run; only the timeouts are faked. */
const turn = () => new Promise(resolve => setImmediate(resolve));

function held() {
  const stdin = new PassThrough();
  const giveUp = vi.fn<() => void>();
  const ended = vi.fn<() => void>();
  const { input, release } = holdStdin(stdin, giveUp);
  const received: string[] = [];
  input.on('data', chunk => received.push(String(chunk)));
  input.on('end', ended);
  input.on('close', ended);
  return { stdin, giveUp, ended, received, release };
}

describe('holdStdin', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes the input on, but not its end', async () => {
    const { stdin, ended, received } = held();
    stdin.end('last line\n');
    await turn();
    expect(stdin.readableEnded).toBe(true);
    expect(received).toEqual(['last line\n']);
    expect(ended).not.toHaveBeenCalled();
  });

  it('gives up once, the limit after the end, never while stdin is open', async () => {
    const { stdin, giveUp } = held();
    await vi.advanceTimersByTimeAsync(DRAIN_LIMIT_MS * 2);
    expect(giveUp).not.toHaveBeenCalled();
    stdin.end();
    await turn();
    await vi.advanceTimersByTimeAsync(DRAIN_LIMIT_MS - 1);
    expect(giveUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DRAIN_LIMIT_MS * 2);
    expect(giveUp).toHaveBeenCalledOnce();
  });

  it('a read error on stdin is no crash; the limit starts', async () => {
    const { stdin, giveUp, ended } = held();
    stdin.destroy(new Error('EIO'));
    await turn();
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DRAIN_LIMIT_MS);
    expect(giveUp).toHaveBeenCalledOnce();
  });

  it('release stops reading stdin and starts the limit', async () => {
    const { stdin, giveUp, received, release } = held();
    release();
    stdin.write('unread\n');
    await turn();
    expect(stdin.isPaused()).toBe(true);
    expect(received).toEqual([]);
    await vi.advanceTimersByTimeAsync(DRAIN_LIMIT_MS);
    expect(giveUp).toHaveBeenCalledOnce();
  });
});

describe('the stdio process', () => {
  it('answers a call still running when stdin closes, then ends by itself', {
    timeout: 30_000,
  }, async () => {
    const requests: Array<() => void> = [];
    // The API answers only once the client has closed its side
    const api = createServer((_request, response) => {
      requests.push(() => {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ success: true, data: { buckets: [] } }));
      });
    });
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
    const { port } = api.address() as AddressInfo;
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('./index.ts', import.meta.url))],
      {
        env: {
          PATH: process.env['PATH'],
          EDGE_ROUTER_URL: `http://127.0.0.1:${port}`,
          EDGE_ROUTER_API_KEY: 'test-key',
        },
      },
    );
    try {
      let output = '';
      child.stdout.on('data', chunk => {
        output += String(chunk);
      });
      const ended = new Promise<number | null>(resolve => child.once('close', resolve));
      const messages = [
        {
          id: 0,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'test', version: '0.0.0' },
          },
        },
        { method: 'notifications/initialized' },
        { id: 1, method: 'tools/call', params: { name: 'list_buckets', arguments: {} } },
      ];
      child.stdin.end(messages.map(m => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''));
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 20_000 });
      // Time for the closed input to reach the server before the API answers
      await new Promise(resolve => setTimeout(resolve, 200));
      requests[0]?.();
      expect(await ended).toBe(0);
      expect(output).toContain('No R2 buckets accessible with current credentials.');
    } finally {
      child.kill('SIGKILL');
      api.close();
    }
  });
});
