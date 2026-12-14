import { Marked, type Tokens } from "marked";
import type { NodeSummary } from "../../types/synapse";

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeUrl(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) return true;
  try {
    const parsed = new URL(trimmed, "https://synapse.local");
    return (
      parsed.protocol === "https:" ||
      parsed.protocol === "http:" ||
      parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

const WIKILINK_RE = /\[\[([^\]|\r\n]+?)(?:\|([^\]\r\n]+?))?\]\]/g;

function buildLookupSet(nodes?: NodeSummary[]): Set<string> | null {
  if (!nodes || nodes.length === 0) return null;
  const set = new Set<string>();
  for (const n of nodes) {
    set.add(n.id.toLowerCase());
    set.add(n.relative_path.toLowerCase());
    const noExt = n.relative_path.replace(/\.md$/i, "").toLowerCase();
    set.add(noExt);
    const stem = noExt.split("/").pop() ?? noExt;
    set.add(stem);
    if (n.title) set.add(n.title.trim().toLowerCase());
  }
  return set;
}

function unescapeBasicHtml(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function renderTextWithWikilinks(
  escapedText: string,
  lookup: Set<string> | null
): string {
  let out = "";
  let lastIndex = 0;
  WIKILINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WIKILINK_RE.exec(escapedText)) !== null) {
    if (match.index > lastIndex) {
      // `marked` already HTML-escapes token.text; do not double-escape it.
      out += escapedText.slice(lastIndex, match.index);
    }
    const rawTarget = unescapeBasicHtml(match[1].trim());
    const displayHtml = match[2]?.trim() || match[1].trim();
    const lookupKey = rawTarget.split("#")[0].trim().toLowerCase();
    const resolved =
      lookup === null ||
      lookup.has(lookupKey) ||
      lookup.has(lookupKey.replace(/\.md$/i, ""));
    const cls = resolved ? "wikilink-chip" : "wikilink-chip unresolved";
    out += `<button type="button" class="${cls}" data-wikilink="${escapeHtml(rawTarget)}" title="Open ${escapeHtml(rawTarget)}">${displayHtml}</button>`;
    lastIndex = WIKILINK_RE.lastIndex;
  }
  if (lastIndex < escapedText.length) {
    out += escapedText.slice(lastIndex);
  }
  return out;
}

export function renderMarkdownToSafeHtml(
  markdown: string,
  nodes?: NodeSummary[]
): string {
  const lookup = buildLookupSet(nodes);

  const instance = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(text);
      },
      link({ href, title, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens);
        if (!isSafeUrl(href)) {
          return inner;
        }
        const safeHref = escapeHtml(href);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        return `<a href="${safeHref}"${titleAttr} target="_blank" rel="noopener noreferrer">${inner}</a>`;
      },
      image({ href, title, text }: Tokens.Image) {
        if (!isSafeUrl(href)) {
          return escapeHtml(text || "");
        }
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text || "")}"${titleAttr} class="max-w-full rounded border border-[color:var(--border-subtle)] my-2" />`;
      },
      text(token: Tokens.Text | Tokens.Escape | Tokens.Tag) {
        if ("tokens" in token && token.tokens && token.tokens.length > 0) {
          return this.parser.parseInline(token.tokens);
        }
        return renderTextWithWikilinks(token.text, lookup);
      },
    },
  });

  const parsed = instance.parse(markdown || "");
  return typeof parsed === "string" ? parsed : "";
}
