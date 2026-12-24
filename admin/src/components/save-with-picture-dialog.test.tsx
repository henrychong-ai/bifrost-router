// @vitest-environment happy-dom

/**
 * The question before a new picture of a file becomes public, in the real
 * dialog: what it says, where the focus is, and when each choice can be made.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PictureProgress } from '@/hooks/use-automatic-picture';
import { QUESTION_STILL_MS, SaveWithPictureDialog } from './save-with-picture-dialog';

const picture = { of: 'a.pdf', bucket: 'files', key: 'k', image: new Blob(['x']) };
const ready = (url = 'blob:one'): PictureProgress => ({ status: 'ready', picture, url });

let root: Root;
const spies = {
  onWith: vi.fn<(...args: unknown[]) => unknown>(),
  onWithout: vi.fn<(...args: unknown[]) => unknown>(),
  onClose: vi.fn<(...args: unknown[]) => unknown>(),
};
const show = (props: Partial<React.ComponentProps<typeof SaveWithPictureDialog>> = {}) =>
  act(async () =>
    root.render(
      <SaveWithPictureDialog
        open
        progress={ready()}
        kind="document"
        storing={false}
        {...spies}
        {...props}
      />,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(each => each.textContent === name)!;
const image = () => document.querySelector('img');
const load = () => act(async () => image()?.dispatchEvent(new Event('load')));
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
/** Which of the two answers can be given now: with, without. */
const answers = (names = ['Save with this picture', 'Save without it']) =>
  names.map(name => button(name).getAttribute('aria-disabled') === 'false');
const click = (name: string) => act(async () => button(name).click());

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('SaveWithPictureDialog', () => {
  it('says what it means, by title and description, with the picture in words', async () => {
    await show();
    const dialog = document.querySelector('[role="dialog"]')!;
    const named = (attribute: string) =>
      document.getElementById(dialog.getAttribute(attribute) ?? '')?.textContent;
    expect(named('aria-labelledby')).toBe("Put this picture on the link's card?");
    expect(named('aria-describedby')).toBe(
      'This picture becomes public: in apps that show the card, everyone in the chat sees it.',
    );
    expect(image()?.alt).toBe('For the card: the first page of the file');
  });

  it('puts the focus on its title, on no button', async () => {
    await show();
    expect(document.activeElement?.textContent).toBe("Put this picture on the link's card?");
  });

  it('takes no answer until it has stood still, and then this very image', async () => {
    await show();
    await load();
    await pass(QUESTION_STILL_MS - 1);
    expect(answers()).toEqual([false, false]);
    // Said to a screen reader, and still reachable; a click does nothing
    expect(button('Save with this picture').disabled).toBe(false);
    await click('Save with this picture');
    await click('Save without it');
    expect([spies.onWith.mock.calls, spies.onWithout.mock.calls]).toEqual([[], []]);
    await pass(1);
    expect(answers()).toEqual([true, true]);
    await click('Save with this picture');
    expect(spies.onWith.mock.calls).toEqual([[picture]]);
    // Another one meanwhile: not that one
    await show({ progress: ready('blob:two') });
    expect(answers()).toEqual([false, false]);
  });

  it('counts again when the picture comes later', async () => {
    await show({ progress: { status: 'drawing' } });
    await pass(QUESTION_STILL_MS);
    expect(answers()).toEqual([false, true]);
    await show();
    expect(answers()).toEqual([false, true]);
    await load();
    expect(answers()).toEqual([false, false]);
    await pass(QUESTION_STILL_MS - 1);
    expect(answers()).toEqual([false, false]);
    await pass(1);
    expect(answers()).toEqual([true, true]);
  });

  it('a click beside it never closes it; Escape does at once', async () => {
    await show();
    await load();
    // The layer under it listens a moment after it is there
    await pass(1);
    const beside = async () => {
      await act(async () => {
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await pass(1);
    };
    await beside();
    await pass(QUESTION_STILL_MS);
    await beside();
    expect(spies.onClose).not.toHaveBeenCalled();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(spies.onClose).toHaveBeenCalledTimes(1);
  });

  it('gives the focus back to where it was', async () => {
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    await show({ open: false });
    await show();
    expect(document.activeElement).not.toBe(field);
    await show({ open: false });
    await pass(1000);
    expect(document.activeElement).toBe(field);
  });

  it('says when the picture cannot be shown', async () => {
    await show();
    await act(async () => image()?.dispatchEvent(new Event('error')));
    await pass(QUESTION_STILL_MS);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('cannot be shown');
    expect(answers()).toEqual([false, true]);
  });

  it.each(['waiting', 'drawing'] as const)('is there while the picture is %s', async status => {
    await show({ progress: { status } });
    expect(document.querySelector('output')?.textContent).toBe('Drawing the picture…');
    await click('Save without it');
    expect(spies.onWithout).not.toHaveBeenCalled();
    await pass(QUESTION_STILL_MS);
    expect(answers()).toEqual([false, true]);
    await click('Save without it');
    expect(spies.onWithout).toHaveBeenCalledTimes(1);
  });

  it('while it is stored neither can be chosen, but it can be closed', async () => {
    await show();
    await load();
    await pass(QUESTION_STILL_MS);
    await show({ storing: true });
    expect(document.body.textContent).toContain('Storing the picture…');
    expect(answers()).toEqual([false, false]);
    await click('Save without it');
    await click('Close');
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expect([spies.onWith.mock.calls, spies.onWithout.mock.calls]).toEqual([[], []]);
  });

  it('asks about a move too', async () => {
    await show({ move: { title: 'Confirm Path Change', question: 'From /a to /b.' } });
    expect(document.body.textContent).toContain('From /a to /b.');
    expect(document.body.textContent).toContain('This picture becomes public');
    expect(button('Migrate with this picture')).toBeTruthy();
    expect(button('Migrate without it')).toBeTruthy();
  });
});
