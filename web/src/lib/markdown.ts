import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const marked = new Marked({ gfm: true, breaks: true, async: false });

// A private instance: mermaid uses the global DOMPurify with hooks of its own,
// and ours (forced link targets, the language-* class) must not mix with them.
const purify = DOMPurify(window);

// The one class agent markdown keeps: a fenced block's language (language-ts),
// which picks its highlighter. Every other class is dropped (FORBID_ATTR).
purify.addHook('uponSanitizeAttribute', (node, data) => {
  if (
    data.attrName === 'class' &&
    node.nodeName === 'CODE' &&
    /^language-[\w+#-]{1,32}$/.test(data.attrValue)
  ) {
    data.forceKeepAttr = true;
  }
});

// Links from agent-authored markdown open in a new tab without referrer/opener.
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/** Agent-authored markdown → sanitized HTML. Never render unsanitized output. */
export function renderMarkdown(source: string): string {
  const html = marked.parse(source) as string;
  return purify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'dialog'],
    // class/id/data-* would let agent text borrow the app's own chrome (e.g. the
    // "session ended" banner) or collide with its element ids.
    FORBID_ATTR: ['style', 'class', 'id'],
    ALLOW_DATA_ATTR: false,
  });
}

/**
 * Inline-only variant for titles, background/summary lines and facts: no block
 * elements, so it can sit inside a heading or a paragraph.
 */
export function renderInlineMarkdown(source: string): string {
  const html = marked.parseInline(source) as string;
  return purify.sanitize(html, {
    ALLOWED_TAGS: ['code', 'em', 'strong', 'del', 'a', 'br'],
    ALLOWED_ATTR: ['href', 'title'],
  });
}
