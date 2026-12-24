import { expect, it } from 'vitest';

it('swallows the refusal of a WebSocket and an EventSource', () => {
  const opened = [WebSocket, EventSource].map(Stream => {
    try {
      return new Stream('https://live.invalid/path') instanceof Stream;
    } catch (error) {
      return String(error);
    }
  });
  expect(opened).toEqual([
    expect.stringContaining('[network-guard] WebSocket'),
    expect.stringContaining('[network-guard] EventSource'),
  ]);
});
