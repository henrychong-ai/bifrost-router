/* oxlint-disable import/default -- Vite ?raw imports return source text */
import { describe, expect, it } from 'vitest';
import source from './files-and-storage.tsx?raw';

/** The guide's Create image from file paragraph describes films (v1.49.0). */
describe('guide: Create image from file and films', () => {
  it('says a film is played for a chosen moment, and no longer that films are unsupported', () => {
    const text = source.replace(/\s+/g, ' ');
    expect(text).toContain("a moment of the route's own film");
    expect(text).toContain('Use this moment');
    expect(text).toContain('A film is played, not downloaded');
    expect(text).toContain('WebM films are not checked in Safari');
    expect(text).not.toContain('does not play in Safari');
    expect(text).not.toContain('Films are not supported yet');
  });
});
