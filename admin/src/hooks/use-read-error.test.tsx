// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useReadError } from './use-read-error';

let root: Root;
let shown: Array<string | null>;

function Probe(props: { error: Error | null; isFetching: boolean; of: string }) {
  shown.push(useReadError(props, props.of)?.message ?? null);
  return null;
}
/** What the last render showed for this state of the read. */
const read = (error: Error | null, isFetching: boolean, of = 'a') => {
  act(() => root.render(<Probe error={error} isFetching={isFetching} of={of} />));
  return shown.at(-1);
};

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  shown = [];
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(() => root.unmount()));

describe('a read’s error', () => {
  const away = new Error('away');

  it('stays while the same thing is asked for again, and goes with the answer', () => {
    expect(read(null, true)).toBeNull();
    expect(read(away, false)).toBe('away');
    expect(read(null, true)).toBe('away');
    expect(read(new Error('still away'), false)).toBe('still away');
    expect(read(null, true)).toBe('still away');
    expect(read(null, false)).toBeNull();
    // A later read of its own starts without it
    expect(read(null, true)).toBeNull();
  });

  it('is never shown for something else', () => {
    expect(read(away, false, 'a')).toBe('away');
    expect(read(null, true, 'b')).toBeNull();
    expect(shown.at(-1)).toBeNull();
    expect(read(null, true, 'a')).toBeNull();
  });
});
