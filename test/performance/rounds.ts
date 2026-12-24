/**
 * Records work in rounds, without a clock. Every recorded call is held
 * until the code under test has nothing left to do but wait; then all calls held so
 * far are carried out and answered together. That is one round. So calls made side by
 * side share a round, a call that needs an earlier answer opens the next one, and the
 * number of rounds is the number of times the code waits, whatever the machine or the
 * test runtime.
 */

/** Records a call under `label`; its promise is answered when its round is. */
export type Hold = (label: string, carryOut: () => unknown) => Promise<unknown>;

export interface Rounds<T> {
  /** The rounds before the answer. */
  waits: string[][];
  /** The rounds after it, of the tasks handed to `later`. */
  background: string[][];
  answer: T;
}

interface HeldCall {
  label: string;
  carryOut: () => unknown;
  answer: (value: unknown) => void;
  fail: (reason: unknown) => void;
}

/** Turns of the event loop after which code that waits for nothing else has stopped. */
const TURNS_UNTIL_STILL = 5;
/** Rounds without a call after which code that has not answered is given up. */
const MAXIMUM_IDLE_ROUNDS = 200;

async function untilStill(): Promise<void> {
  for (let turn = 0; turn < TURNS_UNTIL_STILL; turn += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

/** Whether every task has ended, without waiting for one that has not. */
async function allSettled(tasks: readonly Promise<unknown>[]): Promise<boolean> {
  const pending = Symbol('pending');
  const ended = Promise.allSettled(tasks);
  await untilStill();
  return (await Promise.race([ended, Promise.resolve(pending)])) !== pending;
}

/** Runs `start` and records its calls until it has answered and every later task has ended. */
export async function recordRounds<T>(
  start: (hold: Hold, later: (task: Promise<unknown>) => void) => Promise<T>,
): Promise<Rounds<T>> {
  let held: HeldCall[] = [];
  const hold: Hold = (label, carryOut) =>
    new Promise((answer, fail) => {
      held.push({ label, carryOut, answer, fail });
    });
  const tasks: Promise<unknown>[] = [];

  let answered: { answer: T } | undefined;
  let failure: { reason: unknown } | undefined;
  const run = async () => {
    try {
      answered = { answer: await start(hold, task => void tasks.push(task)) };
    } catch (reason) {
      failure = { reason };
    }
  };
  void run();

  const waits: string[][] = [];
  const background: string[][] = [];
  for (let idle = 0; idle < MAXIMUM_IDLE_ROUNDS; ) {
    await untilStill();
    if (failure) throw failure.reason;
    const round = held;
    held = [];
    if (round.length === 0) {
      if (answered && (await allSettled(tasks))) return { waits, background, ...answered };
      idle += 1;
      continue;
    }
    idle = 0;
    (answered ? background : waits).push(round.map(({ label }) => label));
    // Carried out first, answered after: no answer can make a call join this round
    const results = await Promise.allSettled(round.map(async ({ carryOut }) => carryOut()));
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') round[index]?.answer(result.value);
      else round[index]?.fail(result.reason);
    }
  }
  throw new Error('the code under test waits for something that is not recorded');
}
