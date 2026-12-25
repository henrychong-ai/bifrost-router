import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TargetLink } from './target-link';

const markup = (target: string) =>
  renderToStaticMarkup(
    <TargetLink target={target} className="text-small" linkClassName="underline">
      {target}
    </TargetLink>,
  );

describe('TargetLink', () => {
  it.each([
    'https://example.com/a',
    'http://example.com/a',
    'mailto:a@example.com',
    'tel:+15550100',
  ])('links to %s', target => {
    expect(markup(target)).toBe(
      `<a href="${target}" target="_blank" rel="noopener noreferrer" class="text-small underline">${target}</a>`,
    );
  });

  it('leads to the address as it is read, and shows it as it was written', () => {
    expect(markup('HTTPS://Example.com')).toContain('href="https://example.com/"');
    expect(markup('HTTPS://Example.com')).toContain('>HTTPS://Example.com</a>');
  });

  it.each(['ms-word:x', 'file:///a', 'example.com/a', 'https:example.com/a', ''])(
    'shows %j as text only',
    target => {
      expect(markup(target)).toBe(
        `<span class="text-small [&amp;&gt;svg]:hidden">${target}</span>`,
      );
    },
  );
});
