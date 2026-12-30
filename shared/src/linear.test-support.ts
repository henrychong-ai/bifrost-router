/**
 * Test support for the linear-scan rewrites (v1.39.0): exhaustive short inputs to compare a
 * rewrite with the regex it replaces, and how the time of a function grows with its input
 * (v1.62.1). Not part of the package build (tsconfig excludes `*.test-support.ts`).
 *
 * A check for "linear, not quadratic" that compares one call with a fixed number of
 * milliseconds measures the machine as well: a busy one can hold up any call for longer.
 * Here one long input is compared with 16 of a sixteenth of it, one right after the other.
 * For a linear function that is the same work, so both take equally long and a busy
 * machine interrupts both alike. (One long input against one short one does not hold: the
 * short call slips between two interruptions, the long one cannot.)
 *
 * It catches growth that is clearly faster than linear: where 16 times the input takes more
 * than 48 times as long (LINEAR_LIMIT times its parts), so from about n^1.4 on. It passes
 * n log n, and n^1.25. It cannot see a cheap quadratic part beside a costly linear one
 * either, because only the time of both together is measured. Where that is the risk, count
 * the steps instead (`readDuring` in test/backup/integrity.test.ts).
 */

/** Every string over `alphabet` up to `maxLength` characters. */
export function allStrings(alphabet: readonly string[], maxLength: number): string[] {
  const out = [''];
  let level = [''];
  for (let length = 1; length <= maxLength; length += 1) {
    level = level.flatMap(prefix => alphabet.map(char => prefix + char));
    out.push(...level);
  }
  return out;
}

/** How many short inputs make up the long one. */
const PARTS = 16;

/**
 * What a linear function stays below: it takes as long for the long input as for its
 * parts, so 1. A quadratic one takes 16 times as long, less where the start of each step
 * costs something (a regular expression on parts of 2,000 characters: about 8). The limit
 * is nearly three times from both. Do not raise it to make a test pass.
 */
export const LINEAR_LIMIT = 3;

/**
 * The one fixed time: what one call on the long input may take at most, for a function whose
 * growth is below the limit. It depends on the machine, so it is generous: it only refuses a
 * function that is far too slow all the same. Nothing stops a loop that never returns, the
 * time limit of a test included: that needs its turn too. For any other function the growth
 * is the answer, however long it took.
 */
export const CALL_CEILING_MS = 5_000;

/** A batch takes at least this long: the clock of the Worker pool counts in milliseconds. */
const MIN_BATCH_MS = 5;
/** Before it says that a function is not linear: so many rounds, and so long. */
const ROUNDS = 3;
const PATIENCE_MS = 10_000;

/** The milliseconds that `repeats` calls take. */
async function timeOf<T>(run: (input: T) => unknown, input: T, repeats: number): Promise<number> {
  const started = performance.now();
  for (let call = 0; call < repeats; call += 1) {
    const result = run(input);
    if (result instanceof Promise) await result;
  }
  return performance.now() - started;
}

/**
 * How many times longer `run` takes on an input of `size` than on its 16 parts. The best
 * time of each counts, because another process can only make one longer. Which of the two
 * comes first changes with each round, so an interruption that comes regularly does not
 * always meet the same one. After five rounds an answer far below the limit is enough; for
 * any other it goes on for a while, since a busy machine leaves a gap sooner or later.
 *
 * Throws when the growth is below the limit and even the quickest call on the long input
 * took over {@link CALL_CEILING_MS}. `patienceMs` is for the controls, which know the answer.
 */
export async function growth<T>(
  size: number,
  inputOf: (size: number) => T | Promise<T>,
  run: (input: T) => unknown,
  patienceMs = PATIENCE_MS,
): Promise<number> {
  const part = await inputOf(Math.floor(size / PARTS));
  const whole = await inputOf(size);
  let repeats = 1;
  let best = { parts: Infinity, whole: Infinity };
  const started = performance.now();
  for (let round = 1; round <= ROUNDS || performance.now() - started < patienceMs; round += 1) {
    const isWholeFirst = round % 2 === 0;
    if (isWholeFirst) best.whole = Math.min(best.whole, await timeOf(run, whole, repeats));
    best.parts = Math.min(best.parts, await timeOf(run, part, repeats * PARTS));
    if (best.parts < MIN_BATCH_MS) {
      // Too quick to be measured: again from the start, with more calls in a batch
      repeats *= 2;
      best = { parts: Infinity, whole: Infinity };
      round = 0;
      continue;
    }
    if (!isWholeFirst) best.whole = Math.min(best.whole, await timeOf(run, whole, repeats));
    if (round >= 5 && best.whole / best.parts < LINEAR_LIMIT / 2) break;
  }
  const times = best.whole / best.parts;
  const oneCall = best.whole / repeats;
  if (times < LINEAR_LIMIT && oneCall > CALL_CEILING_MS)
    throw new Error(`One call took ${Math.round(oneCall)} ms, over ${CALL_CEILING_MS} ms`);
  return times;
}
