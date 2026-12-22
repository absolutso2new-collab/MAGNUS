import { Children, isValidElement, type AnchorHTMLAttributes, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { useBridge } from '../bridge-context.js';
import { highlightCode, normalizeLang } from '../highlight.js';
import { splitMarkdownTables, type MdPart } from '../md-tables.js';
import { CopyButton } from './CopyButton.js';

const isHttps = (href: string): boolean => {
  try {
    return new URL(href).protocol === 'https:';
  } catch {
    return false;
  }
};

function Link({ href, children }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const bridge = useBridge();
  if (!href || !isHttps(href)) return <span className="md-dead-link">{children}</span>;
  return (
    <a
      href={href}
      rel="noreferrer noopener"
      onClick={(event) => {
        event.preventDefault();
        void bridge.openExternal(href); // the main process asks the owner first
      }}
    >
      {children}
    </a>
  );
}

const textOf = (node: ReactNode): string => (typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : typeof node === 'number' ? String(node) : '');

/** A fenced block: the language and "Копировать" in a header, coloured words, long lines wrap. The code is drawn as text nodes only. */
function CodeBlock({ code, language }: { code: string; language: string | undefined }) {
  const clean = code.replace(/\n$/, '');
  const lang = normalizeLang(language);
  return (
    <figure className="code">
      <figcaption className="code__head">
        <span className="code__lang">{language && language !== '' ? language : 'код'}</span>
        <CopyButton text={clean} label="Копировать" className="iconbtn iconbtn--small" />
      </figcaption>
      <pre className="code__pre">
        <code data-lang={lang}>
          {highlightCode(clean, language).map((t, i) => (t.kind === 'plain' ? t.text : <span key={i} className={`tok tok--${t.kind}`}>{t.text}</span>))}
        </code>
      </pre>
    </figure>
  );
}

/** react-markdown hands the block as <pre><code class="language-x">: take the text and the language out of the child element. */
function Pre({ children }: { children?: ReactNode }) {
  const child = Children.toArray(children)[0];
  if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    const language = /language-([\w+-]+)/.exec(child.props.className ?? '')?.[1];
    return <CodeBlock code={textOf(child.props.children)} language={language} />;
  }
  return <pre className="code__pre">{children}</pre>;
}

const COMMON = { a: Link, img: () => null, pre: Pre } as const;

/** One cell of a table: inline markdown only (bold, code, links), no paragraph around it. */
function Cell({ text }: { text: string }) {
  return (
    <ReactMarkdown skipHtml rehypePlugins={[rehypeSanitize]} components={{ a: Link, img: () => null, p: ({ children }) => <>{children}</> }}>
      {text}
    </ReactMarkdown>
  );
}

function Table({ part }: { part: Extract<MdPart, { kind: 'table' }> }) {
  return (
    <div className="md-table">
      <table>
        <thead>
          <tr>
            {part.head.map((h, i) => (
              <th key={i} className={part.align[i] ? `al-${part.align[i]}` : undefined}>
                <Cell text={h} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {part.rows.map((row, r) => (
            <tr key={r}>
              {row.map((c, i) => (
                <td key={i} className={part.align[i] ? `al-${part.align[i]}` : undefined}>
                  <Cell text={c} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Model text is untrusted. React-markdown builds React elements (no raw HTML insertion), raw HTML is dropped,
 * the result is sanitized again, images are never loaded and only https links work (through the bridge).
 * Code and tables are drawn by our own components from plain text.
 */
export function Markdown({ text }: { text: string }) {
  const parts = splitMarkdownTables(text);
  return (
    <div className="md">
      {parts.map((p, i) =>
        p.kind === 'table' ? (
          <Table key={i} part={p} />
        ) : (
          <ReactMarkdown key={i} skipHtml rehypePlugins={[rehypeSanitize]} components={COMMON}>
            {p.text}
          </ReactMarkdown>
        ),
      )}
    </div>
  );
}
