/**
 * Made-up links for the dashboard's preview of a gallery that has none yet.
 * Never served to a visitor: only the preview reads them, and the
 * page they are drawn on says that they are samples.
 */

import type { GalleryEntry, GalleryGroup, GalleryKind } from '@bifrost/shared';
import type { GalleryContent } from './model';

const sample = (
  path: string,
  title: string,
  description: string | null,
  group: GalleryGroup,
  kind: GalleryKind,
  featured = false,
): GalleryEntry => ({ path, title, description, group, kind, featured });

export const SAMPLE_CONTENT: GalleryContent = {
  featured: sample(
    '/sample/overview',
    'Sample: where to begin',
    'What there is here, and where to start.',
    'brochures',
    'pdf',
    true,
  ),
  groups: [
    {
      group: 'forms',
      links: [
        sample(
          '/sample/registration',
          'Sample: event registration',
          'The form to complete, with the details of the day.',
          'forms',
          'form',
        ),
        sample('/sample/contact', 'Sample: contact form', null, 'forms', 'form'),
      ],
    },
    {
      group: 'brochures',
      links: [
        sample(
          '/sample/profile',
          'Sample: profile',
          'A short introduction on one page.',
          'brochures',
          'pdf',
        ),
        sample('/sample/introduction', 'Sample: introduction film', null, 'brochures', 'video'),
      ],
    },
    {
      group: 'reports',
      links: [
        sample(
          '/sample/year-in-review',
          'Sample: year in review',
          'The year in brief, with the main events and what comes next.',
          'reports',
          'document',
        ),
      ],
    },
    {
      group: 'other',
      links: [sample('/sample/website', 'Sample: a website', null, 'other', 'page')],
    },
  ],
  shown: 7,
  omitted: 0,
};
