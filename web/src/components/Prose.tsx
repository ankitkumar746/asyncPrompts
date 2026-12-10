import { type ElementType, useLayoutEffect, useMemo, useRef } from 'react';
import { enhanceProse } from '../lib/enhance';
import { cx } from '../lib/format';
import { renderInlineMarkdown, renderMarkdown } from '../lib/markdown';

/**
 * The only two places agent-authored markup reaches the DOM. Both go through
 * lib/markdown (marked → DOMPurify); nothing else may use dangerouslySetInnerHTML.
 */
export function Prose({ source, className }: { source: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  const ref = useRef<HTMLDivElement>(null);

  // Scrolling tables, copyable/highlighted code, diagrams (see lib/enhance).
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run whenever the rendered HTML is replaced
  useLayoutEffect(() => (ref.current ? enhanceProse(ref.current) : undefined), [html]);

  return (
    <div
      ref={ref}
      className={cx('prose', className)}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by renderMarkdown (DOMPurify)
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function Inline({
  source,
  as: Tag = 'span',
  className,
  id,
}: {
  source: string;
  as?: ElementType;
  className?: string | undefined;
  id?: string | undefined;
}) {
  const html = useMemo(() => renderInlineMarkdown(source), [source]);
  return (
    <Tag
      id={id}
      className={className}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by renderInlineMarkdown (DOMPurify)
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
