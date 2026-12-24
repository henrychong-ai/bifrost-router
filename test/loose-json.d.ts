// For the tests only: `await response.json()` has no type of its own here, so a test
// can read what it then asserts. A wrong name fails the assertion when the test runs.
// Only test/tsconfig.json reads this file: in the Worker an answer stays `unknown` and is
// validated.

interface Body {
  // oxlint-disable-next-line typescript/no-explicit-any -- tests only, see above
  json<T = any>(): Promise<T>;
}
interface Response {
  // oxlint-disable-next-line typescript/no-explicit-any -- tests only, see above
  json<T = any>(): Promise<T>;
}
