/**
 * Upgrades sanitized Markdown after it is in the DOM: wide tables scroll,
 * code blocks get a copy button and (with a language) syntax highlighting,
 * and ```mermaid blocks become diagrams. Returns a cleanup function.
 */

const LANGUAGE_ALIASES: Record<string, string> = {
  sh: 'bash',
  zsh: 'bash',
  console: 'shell',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  yml: 'yaml',
  html: 'xml',
  svg: 'xml',
  md: 'markdown',
  rs: 'rust',
  golang: 'go',
  'c++': 'cpp',
  cs: 'csharp',
  kt: 'kotlin',
  rb: 'ruby',
  toml: 'ini',
  docker: 'dockerfile',
  make: 'makefile',
  ps1: 'powershell',
  proto: 'protobuf',
  gql: 'graphql',
  patch: 'diff',
};

const languageOf = (code: Element) =>
  /(?:^|\s)language-([\w+#-]+)/.exec(code.className)?.[1]?.toLowerCase();

const isDark = () => document.documentElement.dataset.theme === 'dark';

function wrapTables(root: HTMLElement) {
  for (const table of root.querySelectorAll(':scope > table')) {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    table.replaceWith(wrap);
    wrap.append(table);
  }
}

/**
 * Table cells wrap at spaces, never inside a word (that would tear short
 * columns into letters). Long code tokens in cells, like file paths, get
 * break points after their separators instead, so they wrap at `/` or `.`.
 */
function wrapCells(root: HTMLElement) {
  // A short cell ("3 days", "Cost") stays on one line.
  for (const cell of root.querySelectorAll<HTMLElement>('td, th')) {
    if ((cell.textContent ?? '').trim().length <= 14) cell.classList.add('cell--short');
  }
  for (const code of root.querySelectorAll<HTMLElement>('td code, th code')) {
    const text = code.textContent ?? '';
    if (text.length < 16) continue;
    const parts = text.split(/(?<=[/\\._:-])/);
    if (parts.length < 2) continue;
    code.replaceChildren(
      ...parts.flatMap((part, i) => (i ? [document.createElement('wbr'), part] : [part])),
    );
  }
}

function addCopyButton(pre: HTMLElement, code: HTMLElement, language: string | undefined) {
  const wrap = document.createElement('div');
  wrap.className = 'code';
  pre.replaceWith(wrap);
  wrap.append(pre);
  const bar = document.createElement('div');
  bar.className = 'code__bar';
  if (language) {
    const tag = document.createElement('span');
    tag.className = 'code__lang';
    tag.textContent = language;
    bar.append(tag);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'code__copy';
  button.textContent = 'Copy';
  button.setAttribute('aria-label', `Copy ${language ?? 'code'}`);
  let reset: number | undefined;
  button.addEventListener('click', () => {
    void navigator.clipboard.writeText(code.textContent ?? '').then(
      () => {
        button.textContent = 'Copied';
        window.clearTimeout(reset);
        reset = window.setTimeout(() => {
          button.textContent = 'Copy';
        }, 1500);
      },
      () => {
        button.textContent = 'Copy failed';
      },
    );
  });
  bar.append(button);
  wrap.prepend(bar);
}

export function enhanceProse(root: HTMLElement): () => void {
  let disposed = false;
  const cleanups: (() => void)[] = [];
  wrapTables(root);
  wrapCells(root);

  const toHighlight: [HTMLElement, string][] = [];
  for (const code of root.querySelectorAll<HTMLElement>('pre > code')) {
    const pre = code.parentElement as HTMLElement;
    // What you see is what you copy: hidden markup inside a code block
    // (<span hidden>, <details>, …) could otherwise smuggle extra commands
    // onto the clipboard. Flattening shows every character that is there.
    code.textContent = code.textContent ?? '';
    const raw = languageOf(code);
    if (raw === 'mermaid') {
      cleanups.push(mountDiagram(pre, code.textContent ?? '', () => disposed));
      continue;
    }
    const language = raw && (Object.hasOwn(LANGUAGE_ALIASES, raw) ? LANGUAGE_ALIASES[raw] : raw);
    addCopyButton(pre, code, raw);
    if (language && language !== 'text' && language !== 'plaintext') {
      toHighlight.push([code, language]);
    }
  }
  if (toHighlight.length) {
    void import('./highlight').then(({ highlightCode }) => {
      if (disposed) return;
      for (const [code, language] of toHighlight) {
        try {
          highlightCode(code, language);
        } catch {
          // one odd block must not stop the others; it stays plain text
        }
      }
    });
  }

  return () => {
    disposed = true;
    for (const cleanup of cleanups) cleanup();
  };
}

/** Sizing for an SVG inside a diagram's shadow root (page CSS can't reach in). */
let shadowBase: CSSStyleSheet | undefined;
const baseSheet = () => {
  if (!shadowBase) {
    shadowBase = new CSSStyleSheet();
    shadowBase.replaceSync(':host{display:block}svg{max-width:100%;height:auto}');
  }
  return shadowBase;
};

/**
 * Replace a ```mermaid block with its diagram, drawn inside a shadow root so
 * the diagram's CSS (which agent text can influence) styles only the diagram.
 * Redrawn when the theme changes.
 */
function mountDiagram(pre: HTMLElement, source: string, disposed: () => boolean): () => void {
  const figure = document.createElement('figure');
  figure.className = 'diagram';
  figure.setAttribute('role', 'img');
  figure.setAttribute('aria-label', 'Diagram');
  pre.replaceWith(figure);
  figure.append(pre); // the source stays visible until the diagram is drawn
  const host = document.createElement('div');
  host.className = 'diagram__canvas';
  const shadow = host.attachShadow({ mode: 'open' });

  const draw = async () => {
    try {
      const { renderDiagram } = await import('./diagram');
      const diagram = await renderDiagram(source, isDark());
      if (disposed()) return;
      shadow.adoptedStyleSheets = [baseSheet(), diagram.sheet];
      shadow.innerHTML = diagram.svg;
      if (host.parentNode !== figure) figure.replaceChildren(host);
    } catch {
      if (disposed()) return;
      figure.replaceChildren(pre);
      figure.dataset.failed = '';
      figure.setAttribute('aria-label', 'Diagram (could not be drawn; source shown)');
    }
  };
  void draw();

  const observer = new MutationObserver(() => void draw());
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
