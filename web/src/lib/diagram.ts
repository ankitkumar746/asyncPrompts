/**
 * Mermaid diagrams from ```mermaid blocks. Loaded on demand (a separate chunk).
 *
 * Agent text is untrusted, and mermaid lets diagram text carry configuration
 * and CSS (%%{init}%% directives, front-matter config, themeCSS, classDef and
 * style lines). So:
 *  - directives and front matter are removed, and every config key that
 *    could change rendering is in `secure`, so it can't be overridden;
 *  - securityLevel "strict": labels are escaped, no click handlers; text
 *    labels only (HTML labels would need <foreignObject>, which we strip);
 *  - the SVG is sanitized again with DOMPurify's SVG profile;
 *  - the diagram's CSS never reaches the document: the caller adopts the
 *    sheet only inside the diagram's own shadow root. (Inline <style> is
 *    forbidden by the page's CSP; a constructed sheet is CSSOM, which CSP does
 *    not govern, hence the shadow root: whatever CSS a diagram carries can only
 *    style that diagram. CSP still blocks any url() fetches.)
 */
import DOMPurify from 'dompurify';
import mermaid from 'mermaid';

let counter = 0;

const FRONT_MATTER = /^\s*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const DIRECTIVE = /%%\{[\s\S]*?\}%%/g;
/** Interactivity is off (strict), and click lines also empty the sanitized nodes. */
const CLICK = /^[ \t]*click[ \t].*$/gm;

/**
 * Drop config carried in the diagram text: front matter, %%{init}%%
 * directives (repeated until stable, so a removal can't splice a new one
 * together) and click lines. `secure` below is the real boundary; this keeps
 * even harmless config out.
 */
export function withoutConfig(source: string): string {
  let current = source;
  for (;;) {
    const next = current.replace(FRONT_MATTER, '').replace(DIRECTIVE, '').replace(CLICK, '');
    if (next === current) return next;
    current = next;
  }
}

/** Private DOMPurify instance, so mermaid's own hooks on the global one don't apply. */
const purify = DOMPurify(window);

export interface Diagram {
  svg: string;
  sheet: CSSStyleSheet;
}

export async function renderDiagram(source: string, dark: boolean): Promise<Diagram> {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    secure: [
      'secure',
      'securityLevel',
      'startOnLoad',
      'maxTextSize',
      'maxEdges',
      'theme',
      'themeCSS',
      'themeVariables',
      'darkMode',
      'fontFamily',
      'htmlLabels',
      'look',
      'handDrawnSeed',
      'suppressErrorRendering',
      'altFontFamily',
      'fontSize',
      'arrowMarkerAbsolute',
      'deterministicIds',
      'deterministicIDSeed',
      'wrap',
      'markdownAutoWrap',
      'layout',
      'elk',
    ],
    theme: dark ? 'dark' : 'neutral',
    htmlLabels: false, // SVG <text> labels: HTML labels need <foreignObject>, which we strip
    fontFamily: 'inherit',
  });
  const id = `ap-diagram-${++counter}`;
  try {
    const { svg } = await mermaid.render(id, withoutConfig(source));
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const css = [...doc.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
    for (const s of doc.querySelectorAll('style')) s.remove();
    const clean = purify.sanitize(new XMLSerializer().serializeToString(doc.documentElement), {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_ATTR: ['id', 'class', 'style'],
    });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return { svg: clean, sheet };
  } finally {
    // mermaid leaves a scratch element behind when it fails to parse.
    document.getElementById(`d${id}`)?.remove();
    document.getElementById(id)?.remove();
  }
}
