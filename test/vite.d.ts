// The two Vite features the test files use (Vite's own client types are not a
// dependency of the root package): `import.meta.glob`, and `?raw` imports of a file's text.

interface ImportMeta {
  glob<T = unknown>(
    patterns: string | string[],
    options?: { query?: string; import?: string; eager?: boolean },
  ): Record<string, T>;
}

declare module '*?raw' {
  const content: string;
  export default content;
}
