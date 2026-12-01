import type { ReactNode } from 'react'

/**
 * Turns a plain-text mail body into MessageReader children: paragraphs,
 * quoted replies, bold text and safe Markdown-like links.
 *
 * Deterministic and safe. The output never loads images or renders mail HTML.
 * Only http(s) links and domain-like targets become anchors; other schemes
 * stay inert. Anything it doesn't recognise exactly is left as it was.
 *
 * - A blank line starts a new paragraph; single line breaks stay.
 * - Lines starting with `>` become a quote, nested up to eight deep.
 * - `[label](url)` becomes a safe external link. A target such as
 *   `example.com` is normalized to `https://example.com`. Spark's redundant
 *   `[[label](url)](url)` form is flattened too.
 * - `![alt](url)` shows `alt`, or nothing, and never loads.
 * - `**bold**` and `__bold__` lose their markers when both ends are clear.
 */
export function formatMessageBody(text: string): ReactNode[] {
  return blocks(text.replace(/\r\n?/g, '\n').split('\n'), 0)
}

const maxQuoteDepth = 8
const quoteMarker = /^[ \t]{0,3}>[ \t]?/
const isBlank = (line: string) => line.trim() === ''
const isQuoted = (line: string, depth: number) => depth < maxQuoteDepth && quoteMarker.test(line)

function blocks(lines: readonly string[], depth: number): ReactNode[] {
  const out: ReactNode[] = []
  for (let start = 0; start < lines.length;) {
    const quoted = isQuoted(lines[start] ?? '', depth)
    const belongs = quoted
      ? (line: string) => isQuoted(line, depth)
      : (line: string) => !isBlank(line) && !isQuoted(line, depth)
    // A blank line is a run of one that makes no block.
    const end = Math.max(runEnd(lines, start, belongs), start + 1)
    const run = lines.slice(start, end)
    const block = quoted ? quote(run, depth, start) : paragraph(run, start)
    if (block) out.push(block)
    start = end
  }
  return out
}

/** Index of the first line from `start` on that doesn't belong to the run. */
function runEnd(lines: readonly string[], start: number, belongs: (line: string) => boolean) {
  const end = lines.findIndex((line, index) => index >= start && !belongs(line))
  return end === -1 ? lines.length : end
}

function quote(lines: readonly string[], depth: number, key: number): ReactNode {
  const children = blocks(
    lines.map((line) => line.replace(quoteMarker, '')),
    depth + 1,
  )
  if (children.length === 0) return null
  return (
    <blockquote key={key} className="message-reader__quote">
      {children}
    </blockquote>
  )
}

function paragraph(lines: readonly string[], key: number): ReactNode {
  const text = lines.join('\n')
  if (isBlank(text)) return null
  const children = withBold(text)
  return children.length === 0 ? null : <p key={key}>{children}</p>
}

// `[label](url)` or `![alt](url)`. A label holds no brackets or line breaks,
// except one whole image, as in a linked logo. A URL holds no spaces or
// angle brackets and at most balanced single parentheses, or is `<url>`.
const link =
  /(!?)\[((?:[^[\]\n]|!\[[^[\]\n]*\]\([^\s()<>]*\))*)\]\((<[^\s<>]*>|[^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)\)/g
const image = /!\[([^[\]\n]*)\]\([^\s()<>]*\)/g
const nestedLink = /\[\[([^[\]\n]+)\]\(([^\s()<>]+)\)\]\(([^\s()<>]+)\)/g
const domainTarget =
  /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#][^\s<>]*)?$/i

/** Spark sometimes wraps one Markdown link in the same link a second time. */
function flattenNestedLinks(text: string): string {
  return text.replace(nestedLink, (match, label: string, inner: string, outer: string) =>
    inner === outer ? `[${label}](${outer})` : match,
  )
}

/** A browser-safe web URL, adding https only to a domain-like target. */
function safeHref(target: string): string | undefined {
  const raw = target.replace(/^<(.*)>$/, '$1')
  const candidate = domainTarget.test(raw) ? `https://${raw}` : raw
  try {
    const url = new URL(candidate)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

function linkText(label: string, href: string): string {
  return label.replace(image, '$1').trim() || new URL(href).hostname.replace(/^www\./, '')
}

type LinkTokens = Readonly<{ text: string; nodes: readonly ReactNode[] }>
type RenderedLink = Readonly<{ text: string; node?: ReactNode }>

function renderLink(match: RegExpMatchArray, tokenIndex: number): RenderedLink {
  const [markup, bang, label = '', target = ''] = match
  const href = safeHref(target)
  const plainLabel = label.replace(image, '$1').trim()
  const words = bang === '!' || !href ? plainLabel : linkText(label, href)
  if (bang === '!') return { text: words }
  if (!href || words === '') return { text: words || markup }

  return {
    text: `\uE000${String(tokenIndex)}\uE001`,
    node: (
      <a
        key={match.index}
        className="message-reader__link"
        href={href}
        target="_blank"
        rel="noreferrer noopener"
      >
        {formatBold(words, (plain) => [plain])}
      </a>
    ),
  }
}

/** Replaces safe links with private-use tokens so bold parsing can't alter URLs. */
function tokenizeLinks(text: string): LinkTokens {
  const source = flattenNestedLinks(text)
  const out: string[] = []
  const nodes: ReactNode[] = []
  let last = 0
  for (const match of source.matchAll(link)) {
    if (match.index > last) out.push(source.slice(last, match.index))
    const rendered = renderLink(match, nodes.length)
    out.push(rendered.text)
    if (rendered.node) nodes.push(rendered.node)
    last = match.index + match[0].length
  }
  if (last < source.length) out.push(source.slice(last))
  return { text: out.join(''), nodes }
}

// `**text**` or `__text__`: the markers touch the text inside, which has no
// marker character or line break, and no letter, digit or marker touches them
// from outside, so `snake__case__name` and `2**8**2` stay as written.
const bold =
  /(?<![\p{L}\p{N}*_])(?:\*\*(?![\s*])([^*\n]*?[^\s*])\*\*|__(?![\s_])([^_\n]*?[^\s_])__)(?![\p{L}\p{N}*_])/gu

const linkToken = /\uE000(\d+)\uE001/g

function resolveTokens(text: string, nodes: readonly ReactNode[]): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(linkToken)) {
    if (match.index > last) out.push(text.slice(last, match.index))
    const node = nodes[Number(match[1])]
    if (node) out.push(node)
    last = match.index + match[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function formatBold(text: string, renderText: (text: string) => ReactNode[]): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(bold)) {
    if (match.index > last) out.push(...renderText(text.slice(last, match.index)))
    out.push(<strong key={match.index}>{renderText(match[1] ?? match[2] ?? '')}</strong>)
    last = match.index + match[0].length
  }
  if (last < text.length) out.push(...renderText(text.slice(last)))
  return out
}

function withBold(text: string): ReactNode[] {
  const tokens = tokenizeLinks(text)
  return formatBold(tokens.text, (plain) => resolveTokens(plain, tokens.nodes))
}
