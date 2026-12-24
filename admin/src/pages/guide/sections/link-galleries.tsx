import {
  GALLERY_DESCRIPTION_MAX_LENGTH,
  GALLERY_GROUP_LABELS,
  GALLERY_GROUPS,
  GALLERY_MAX_LINKS,
  GALLERY_TITLE_MAX_LENGTH,
  galleryDomains,
} from '@bifrost/shared';
import { FactChip, GuideSection, Tip } from '../guide-primitives';
import { GUIDE_SECTIONS } from '../guide-registry';

const meta = GUIDE_SECTIONS.find(s => s.id === 'link-galleries')!;

export function LinkGalleriesSection() {
  const domains = galleryDomains();
  return (
    <GuideSection
      meta={meta}
      description="One public page per link domain, with only the links you choose."
    >
      <p>
        A link gallery is a page at the root of a link domain. It lists the links you have marked
        for it, and nothing else.{' '}
        {domains.length === 0 ? (
          'No domain of this deployment can have one yet: whoever deploys the router names them in its configuration.'
        ) : (
          <>
            These domains can have one:{' '}
            {domains.map((domain, index) => (
              <span key={domain}>
                {index > 0 && ', '}
                <FactChip>{domain}</FactChip>
              </span>
            ))}
            .
          </>
        )}{' '}
        A domain that leads to a website never has one.
      </p>
      <p>
        <strong>Add a link.</strong> Open the link on the Routes page and switch on{' '}
        <strong>Show in the link gallery</strong>. Give it a title (up to {GALLERY_TITLE_MAX_LENGTH}{' '}
        characters) and, if it helps, a one-line description (up to {GALLERY_DESCRIPTION_MAX_LENGTH}
        ). Choose its group: {GALLERY_GROUPS.map(group => GALLERY_GROUP_LABELS[group]).join(', ')}.
        One link per page can come first, as <strong>Start here</strong>. A gallery takes up to{' '}
        {GALLERY_MAX_LINKS} links, and a new one can take a minute to appear.
      </p>
      <Tip>
        The title and description are public. Never put a private note in them. The page never shows
        a link's target.
      </Tip>
      <p>
        <strong>Remove a link.</strong> Switch the setting off, disable the link or delete it. It is
        gone from the page the next time somebody loads it. If a note says that the gallery list
        could not be updated, the change is saved all the same: a link you took off is no longer
        shown after about a minute, and a newly marked one appears later, normally within the hour.
        A search engine can keep showing an old result for some time.
      </p>
      <p>
        <strong>What can never be listed.</strong> Links to the Admin API or to a private network,
        wildcard links, the link at <FactChip>/</FactChip>, and links whose target looks like it
        carries a password or key.
      </p>
      <p>
        <strong>See the page first.</strong> The Link Gallery page has a <strong>Preview</strong>{' '}
        for each domain, on a desktop or phone width and in light or dark. It is the page visitors
        would get. While nothing is marked, it shows samples that say so.
      </p>
      <p>
        <strong>Switch it on.</strong> Every gallery starts off. On the Link Gallery page you switch
        on the page, and separately allow search engines to list it. While a gallery is on but
        empty, visitors are sent to the website. An enabled link at <FactChip>/</FactChip> always
        wins over the gallery: disable it first.
      </p>
    </GuideSection>
  );
}
