import type { AutomaticCardKind } from '@bifrost/shared';

/** What the automatic picture of a file shows, in words. */
export const PICTURE_OF: Readonly<Record<AutomaticCardKind, string>> = {
  document: 'the first page of the file',
  film: 'a moment of the film',
};

/** What saving a link with a new one means, before somebody does. */
export const PICTURE_BECOMES_PUBLIC =
  'This picture becomes public: in apps that show the card, everyone in the chat sees it.';

/** Who sees it: not every app shows the card, some show the file itself. */
export const PICTURE_SEEN_BY =
  'In apps that show the card, everyone in the chat sees it without opening the link.';
