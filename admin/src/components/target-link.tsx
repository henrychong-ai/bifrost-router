import { redirectTargetUrl } from '@bifrost/shared';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The target of a route: a link in a new tab, or the same text without one when
 * it is no address the Worker would lead a visitor to (`redirectTargetUrl`). A
 * route stored before that rule, and a visit recorded then, can hold any.
 */
export function TargetLink({
  target,
  className,
  linkClassName,
  children,
}: {
  target: string;
  /** For the link and the text. */
  className: string;
  /** For the link only. */
  linkClassName: string;
  children: ReactNode;
}) {
  const url = redirectTargetUrl(target);
  if (!url) {
    // Without the "opens in a new tab" icon beside the text
    return <span className={cn(className, '[&>svg]:hidden')}>{children}</span>;
  }
  return (
    <a
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(className, linkClassName)}
    >
      {children}
    </a>
  );
}
