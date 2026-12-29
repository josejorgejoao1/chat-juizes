import DOMPurify from 'dompurify';
import { marked } from 'marked';

/**
 * Renders a reply as safe HTML. Nothing may load from the network (an image URL could carry
 * personal data), and links carrying restored values are disarmed.
 */
export function renderMarkdown(markdown: string, secrets: string[]): DocumentFragment {
  const html = marked.parse(markdown, { gfm: true, breaks: true, async: false });
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['img', 'picture', 'source', 'video', 'audio', 'style', 'form', 'input', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style', 'id', 'class', 'background'],
  }) as DocumentFragment;
  const lower = secrets.map((s) => s.toLowerCase());
  for (const link of fragment.querySelectorAll('a[href]')) {
    let href = link.getAttribute('href')!;
    try {
      href = decodeURIComponent(href);
    } catch {
      // Keep the raw form for the comparison.
    }
    if (lower.some((s) => href.toLowerCase().includes(s))) link.removeAttribute('href');
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  }
  return fragment;
}
