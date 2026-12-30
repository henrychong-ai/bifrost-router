/** The controls of `growth`: what it says of functions whose growth is known. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CALL_CEILING_MS, growth, LINEAR_LIMIT } from './linear.test-support.js';

const slashes = (size: number) => `a${'/'.repeat(size)}b`;
/** Looks at each unit once. */
const linear = (text: string) => {
  let found = 0;
  for (let at = 0; at < text.length; at += 1) if (text.charCodeAt(at) === 47) found += 1;
  return found;
};
/** Goes through the rest of the text again from each unit. */
const quadratic = (text: string) => {
  let found = 0;
  for (let from = 0; from < text.length; from += 1)
    for (let at = from; at < text.length; at += 1) if (text.charCodeAt(at) === 47) found += 1;
  return found;
};
const former = (text: string) => text.replace(/\/+$/, '');

describe('growth', () => {
  it('is below the limit for a linear function, and for one that reads nothing', async () => {
    expect(await growth(200_000, slashes, linear)).toBeLessThan(LINEAR_LIMIT);
    expect(await growth(200_000, slashes, text => text.at(-1))).toBeLessThan(LINEAR_LIMIT);
    const later = (text: string) => Promise.resolve(linear(text));
    expect(await growth(200_000, slashes, later)).toBeLessThan(LINEAR_LIMIT);
  });

  // Inputs on which one call takes some 10 to 50 ms, and a second instead of three: the
  // answer is known. With room, so that a regression is caught on a busy machine as well
  it('is far above the limit for a quadratic one', async () => {
    expect(await growth(6_000, slashes, quadratic, 1_000)).toBeGreaterThan(LINEAR_LIMIT * 1.5);
  });

  it('is above it for the regular expression that the scans replaced', async () => {
    expect(await growth(11_000, slashes, former, 1_000)).toBeGreaterThan(LINEAR_LIMIT);
  });
});

/** A function that takes `perUnit` ms for each unit of its input, or for its square. */
const slow = (perUnit: number, power = 1) => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const sizes: number[] = [];
  const run = (size: number) => {
    sizes.push(size);
    now += size ** power * perUnit;
  };
  return { run, sizes };
};
const itself = (size: number) => size;
// The long input takes four times its time, for as long as the machine is busy
const heldUp = (busyFor: number) => {
  const { run } = slow(0.1);
  return (size: number) => run(size === 1_600 && performance.now() < busyFor ? size * 4 : size);
};

describe('growth on a clock that only the function moves', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses a linear function whose one call takes longer than the ceiling', async () => {
    expect(await growth(1_600, itself, slow(CALL_CEILING_MS / 1_600).run)).toBe(1);
    vi.restoreAllMocks();
    await expect(growth(1_600, itself, slow((CALL_CEILING_MS + 16) / 1_600).run)).rejects.toThrow(
      'One call took 5016 ms, over 5000 ms',
    );
  });

  it('goes by the quickest call for that, not by the first', async () => {
    let calls = 0;
    const { run } = slow(1);
    const first = (size: number) => {
      calls += 1;
      run(calls <= 17 ? size * 10 : size);
    };
    expect(await growth(1_600, itself, first)).toBe(1);
  });

  it('gives the growth of a quadratic function, however long a call takes', async () => {
    expect(await growth(1_600, itself, slow(1, 2).run)).toBe(16);
  });

  it('waits some 10 seconds for a gap on a busy machine before it says that growth is above the limit', async () => {
    expect(await growth(1_600, itself, heldUp(9_000))).toBe(1);
    vi.restoreAllMocks();
    expect(await growth(1_600, itself, heldUp(Infinity))).toBe(4);
    expect(performance.now()).toBeGreaterThan(10_000);
    expect(performance.now()).toBeLessThan(11_000);
  });

  it('begins with the parts and with the long input in turn', async () => {
    const { run, sizes } = slow(1);
    await growth(1_600, itself, run);
    const parts = Array.from({ length: 16 }, () => 100);
    expect(sizes.slice(0, 51)).toEqual([...parts, 1_600, 1_600, ...parts, ...parts, 1_600]);
  });
});
