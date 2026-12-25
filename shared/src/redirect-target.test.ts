import { describe, expect, it } from 'vitest';
import { redirectTargetUrl } from './redirect-target.js';

describe('redirectTargetUrl', () => {
  it.each([
    ['https://example.com/a', 'https://example.com/a'],
    ['HTTP://example.com', 'http://example.com/'],
    ['mailto:a@example.com', 'mailto:a@example.com'],
    ['tel:+15550100', 'tel:+15550100'],
    ['ms-word:ofe|u|https://example.com/a.docx', undefined],
    [' javascript:alert(1)', undefined],
    ['HtTpS://user@example.com:8443?a#b', 'https://user@example.com:8443/?a#b'],
    ['https:example.com', undefined],
    ['https:/example.com', undefined],
    ['http:example.com/a', undefined],
    ['https:///example.com', undefined],
    ['https:\\\\example.com', undefined],
    ['https://\\example.com', undefined],
    [' https://example.com', undefined],
    ['https://', undefined],
    ['example.com:8080/a', undefined],
    ['example.com/a', undefined],
    ['', undefined],
  ])('%j leads to %j', (target, href) => {
    expect(redirectTargetUrl(target)?.href).toBe(href);
  });
});
