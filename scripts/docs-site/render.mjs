// Markdown rendering for OKF concepts: GitHub-compatible heading slugs, in-bundle
// link rewriting (.md -> .html, page-relative URLs), and footnotes whose labels are
// the sources[].id join keys (SPEC 5.1).

import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import path from 'node:path';
import { resolveRef } from './okf.mjs';

/**
 * github-slugger compatible: lowercase, keep alphabetic characters, marks, decimal digits,
 * connector punctuation, spaces and hyphens; spaces become "-"; no trimming.
 */
export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

export class Slugger {
  constructor() {
    this.seen = new Map();
  }
  slug(text) {
    // Same algorithm as github-slugger: count occurrences of the base slug and
    // skip any suffixed slug that is already taken.
    const base = slugify(text);
    let slug = base;
    while (this.seen.has(slug)) {
      this.seen.set(base, this.seen.get(base) + 1);
      slug = `${base}-${this.seen.get(base)}`;
    }
    this.seen.set(slug, 0);
    return slug;
  }
}

/** Page output path for a bundle Markdown path: a/b.md -> a/b.html */
export function htmlPath(mdPath) {
  return mdPath.replace(/\.md$/, '.html');
}

/** Page-relative URL from one output file to another output path (both POSIX, bundle-relative). */
export function relUrl(fromOut, toOut) {
  const fromDir = path.posix.dirname(fromOut);
  let rel = path.posix.relative(fromDir === '.' ? '' : fromDir, toOut);
  if (toOut.endsWith('/') && !rel.endsWith('/')) rel += '/';
  if (rel === '') rel = path.posix.basename(toOut) || './';
  return rel
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

const SAFE_SCHEME = /^(https?:|mailto:)/i;

function inlineText(tokens) {
  let s = '';
  for (const t of tokens ?? []) {
    if (t.type === 'text' || t.type === 'code_inline' || t.type === 'html_inline') s += t.content;
    else if (t.type === 'softbreak' || t.type === 'hardbreak') s += ' ';
    else if (t.type === 'image') s += inlineText(t.children);
    else if (t.children) s += inlineText(t.children);
  }
  return s;
}

export function createMarkdown() {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
  md.use(footnote);

  // Footnote ids are unique per page: labels are slugged, inline notes get their own prefix,
  // and collisions after slugging get a numeric suffix.
  md.renderer.rules.footnote_anchor_name = (tokens, idx, options, env) => {
    const meta = tokens[idx].meta;
    env.fnIds ??= new Map();
    env.fnSlugger ??= new Slugger();
    if (!env.fnIds.has(meta.id)) {
      const base = meta.label !== undefined ? slugify(meta.label) || 'note' : `inline-${meta.id + 1}`;
      env.fnIds.set(meta.id, env.fnSlugger.slug(base));
    }
    return `-${env.fnIds.get(meta.id)}`;
  };
  // Footnote definitions get a link to the matching entry in the page's sources panel.
  const defaultOpen = md.renderer.rules.footnote_open;
  md.renderer.rules.footnote_open = (tokens, idx, options, env, slf) => {
    const html = defaultOpen(tokens, idx, options, env, slf);
    const label = tokens[idx].meta.label;
    if (label !== undefined && env.sourceAnchors?.has(label)) {
      const anchor = md.utils.escapeHtml(env.sourceAnchors.get(label));
      return `${html}<a class="fn-source" href="#${anchor}" title="Show this source">source</a> `;
    }
    return html;
  };
  md.renderer.rules.footnote_block_open = () =>
    '<section class="footnotes" aria-label="Footnotes">\n<h2 class="footnotes-title">Notes</h2>\n<ol class="footnotes-list">\n';

  // Headings get ids and a self-link.
  md.renderer.rules.heading_open = (tokens, idx, options, env, slf) => {
    const t = tokens[idx];
    const id = t.attrGet('id');
    return `<${t.tag}${id ? ` id="${md.utils.escapeHtml(id)}"` : ''}${slf.renderAttrs({ attrs: (t.attrs ?? []).filter(([k]) => k !== 'id') })}>`;
  };
  md.renderer.rules.heading_close = (tokens, idx) => {
    const open = tokens[idx - 2];
    const id = open?.attrGet?.('id');
    const anchor = id ? `<a class="heading-anchor" href="#${md.utils.escapeHtml(id)}" aria-label="Link to this section">#</a>` : '';
    return `${anchor}</${tokens[idx].tag}>\n`;
  };
  // External links open normally but are marked; tables scroll on small screens.
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';
  return md;
}

/**
 * Render one bundle Markdown file.
 * ctx: { md, file (bundle path), outPath, body, stripTitle, sourceAnchors: Map(source id -> element id),
 *        shiftHeadings: bool, isPage(path)->bool, isDir(path)->bool }
 * Returns { html, titleId, headings:[{level,id,text}], anchors:Set, links:[{href, target, line, kind}],
 *           footnoteLabels, text }
 */
export function renderDoc(ctx) {
  const { md, file, outPath, body } = ctx;
  const env = { sourceAnchors: ctx.sourceAnchors ?? new Map() };
  const tokens = md.parse(body, env);
  const slugger = new Slugger();
  let titleId = null;

  // Drop a leading H1 only when it repeats the frontmatter title. Its slug is still taken
  // first, so later heading ids match the ones GitHub gives the same file.
  if (ctx.stripTitle && tokens[0]?.type === 'heading_open' && tokens[0].tag === 'h1') {
    const raw = inlineText(tokens[1]?.children);
    if (raw.trim() === String(ctx.stripTitle).trim()) {
      titleId = slugger.slug(raw);
      tokens.splice(0, 3);
    }
  }
  // Index pages use "#" for section headings (OKF 8); the page title is the only <h1>.
  if (ctx.shiftHeadings) {
    for (const t of tokens) {
      if ((t.type === 'heading_open' || t.type === 'heading_close') && t.tag !== 'h6') t.tag = `h${Number(t.tag.slice(1)) + 1}`;
    }
  }

  const headings = [];
  const anchors = new Set(titleId ? [titleId] : []);
  const links = [];
  let plain = '';

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'heading_open') {
      const text = inlineText(tokens[i + 1]?.children);
      const id = slugger.slug(text);
      t.attrSet('id', id);
      anchors.add(id);
      headings.push({ level: Number(t.tag.slice(1)), id, text });
    }
    if (t.type === 'inline') {
      plain += `${inlineText(t.children)} `;
      walkInline(t.children, t.map ? t.map[0] + 1 : null);
    }
    if (t.type === 'fence' || t.type === 'code_block') plain += `${t.content} `;
  }

  function walkInline(children, line) {
    for (const c of children ?? []) {
      if (c.type === 'link_open') rewrite(c, 'href', line);
      else if (c.type === 'image') rewrite(c, 'src', line);
      if (c.children) walkInline(c.children, line);
    }
  }

  function rewrite(token, attr, line) {
    const raw = token.attrGet(attr);
    if (raw === null) return;
    // markdown-it normalizes (percent-encodes) URLs; decode for resolution.
    const ref = resolveRef(raw, file);
    if (ref.kind === 'external') {
      if (!SAFE_SCHEME.test(ref.url) && !ref.url.startsWith('//')) {
        token.attrSet(attr, '#');
      } else if (attr === 'href') {
        token.attrSet('class', 'external');
        token.attrSet('rel', 'noopener');
      }
      links.push({ kind: 'external', href: raw, line });
      return;
    }
    if (ref.kind === 'fragment') {
      links.push({ kind: 'fragment', href: raw, target: file, fragment: ref.fragment, line });
      return;
    }
    if (ref.kind === 'outside') {
      links.push({ kind: 'outside', href: raw, line });
      token.attrSet(attr, '#');
      return;
    }
    let target = ref.path;
    let out;
    if (target === '' || target.endsWith('/')) {
      // A directory link points at its index page.
      target = `${target}index.md`;
    } else if (!ctx.isPage(target) && ctx.isDir?.(target)) {
      target = `${target}/index.md`;
    }
    if (ctx.isPage(target)) out = htmlPath(target);
    else out = target;
    const frag = ref.fragment ? `#${encodeURIComponent(ref.fragment).replace(/%2F/g, '/')}` : '';
    token.attrSet(attr, relUrl(outPath, out) + frag);
    links.push({ kind: 'internal', href: raw, target, fragment: ref.fragment, line });
  }

  const html = md.renderer.render(tokens, md.options, env);
  // Footnote ids are anchors too.
  for (const m of html.matchAll(/ id="(fn(?:ref)?-[^"]+)"/g)) anchors.add(m[1]);
  const footnoteLabels = Object.keys(env.footnotes?.refs ?? {}).map((k) => k.replace(/^:/, ''));
  return { html, titleId, headings, anchors, links, footnoteLabels, text: plain.replace(/\s+/g, ' ').trim() };
}
