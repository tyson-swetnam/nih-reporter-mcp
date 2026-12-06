#!/usr/bin/env node
// Static site generator for an OKF v0.3 bundle (docs/ -> _site/).
//
// Every page shows the OKF signals a consumer is expected to surface: type, status,
// trust tier (from current verification events only), freshness (from stale_after
// only), sources with their credibility signals, per-claim footnotes linked to those
// sources, superseded_by banners, tags and backlinks. The raw Markdown files are
// copied next to the HTML so agents can read the bundle itself, and bundle.json is a
// machine-readable manifest of all concepts.
//
// Usage: node scripts/docs-site/build.mjs [--bundle docs] [--out _site] [--strict] [--now ISO]

import { realpathSync } from 'node:fs';
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { freshness, generatedOf, isScopeDescriptor, loadBundle, parseTimestamp, present, resolveRef } from './okf.mjs';
import { Slugger, createMarkdown, htmlPath, relUrl, renderDoc, slugify } from './render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const mdText = (s) => String(s).replace(/[[\]\\*_`<>]/g, '\\$&');
const RESERVED_OUTPUTS = ['assets/site.css', 'assets/site.js', 'tags.html', 'search-index.json', 'bundle.json', '.nojekyll'];
const DEFAULT_REPO = 'https://github.com/tyson-swetnam/nih-reporter-mcp';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const SAFE_URL = /^(https?:|mailto:)/i;

function fmtDate(v) {
  if (!present(v)) return '';
  const d = parseTimestamp(v);
  return d ? d.toISOString().slice(0, 10) : String(v);
}

function firstH1(body) {
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

/** Refuse output directories whose removal would destroy the bundle or other work. */
async function assertSafeOutDir(outDir, bundleDir) {
  const contains = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  if (contains(outDir, bundleDir)) throw new Error(`refusing to write to ${outDir}: it is or contains the bundle ${bundleDir}`);
  if (contains(outDir, process.cwd())) throw new Error(`refusing to write to ${outDir}: it contains the working directory`);
  if (contains(bundleDir, outDir)) throw new Error(`refusing to write to ${outDir}: it is inside the bundle ${bundleDir}`);
  let entries;
  try {
    entries = await readdir(outDir);
  } catch {
    return; // does not exist yet
  }
  if (entries.length && !entries.includes('.nojekyll')) {
    throw new Error(`refusing to replace ${outDir}: it is not empty and was not written by this generator`);
  }
}

/**
 * Build the site. Returns { errors, warnings, pages, concepts }.
 * Broken links are always reported. They are errors only with `strict`, and never
 * for deprecated concepts (OKF consumers must accept broken links, SPEC 6.1).
 */
export async function buildSite({
  bundleDir,
  outDir,
  now = new Date(),
  strict = false,
  repoUrl = DEFAULT_REPO,
  branch = 'main',
  repoPath = 'docs',
} = {}) {
  const bundle = await loadBundle(bundleDir);
  const errors = [];
  const warnings = [];
  const report = (level, file, message) => (level === 'error' ? errors : warnings).push(`${file}: ${message}`);
  for (const p of bundle.problems) report(p.level, p.file, p.message);

  const fileSet = new Set(bundle.files);
  for (const r of RESERVED_OUTPUTS) {
    if (fileSet.has(r)) report('error', r, 'collides with a file the site generator writes');
  }

  // ---- pages: every Markdown file, plus generated listings for directories without index.md
  const mdFiles = bundle.files.filter((f) => f.endsWith('.md'));
  const dirs = new Set(['']);
  for (const f of bundle.files) {
    let d = path.posix.dirname(f);
    while (d !== '.' && d !== '') {
      dirs.add(d);
      d = path.posix.dirname(d);
    }
  }
  const indexFor = (d) => (d ? `${d}/index.md` : 'index.md');
  const autoIndexes = [...dirs].filter((d) => !fileSet.has(indexFor(d))).map(indexFor);
  const pageSet = new Set([...mdFiles, ...autoIndexes]);
  for (const p of pageSet) {
    if (fileSet.has(htmlPath(p))) report('error', htmlPath(p), `collides with the page generated from ${p}`);
    if (RESERVED_OUTPUTS.includes(htmlPath(p))) report('error', p, `its page ${htmlPath(p)} collides with a file the site generator writes`);
  }
  const isPage = (p) => pageSet.has(p);
  const concepts = bundle.concepts;
  const meta = bundle.meta ?? {};
  const bundleTitle = present(meta.title) ? String(meta.title) : 'Documentation';

  const dirLabel = (d) => {
    const idx = bundle.indexes.get(indexFor(d));
    const h = idx ? firstH1(idx.body) : null;
    if (d === '') return 'Home';
    return h || path.posix.basename(d).replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  };

  const md = createMarkdown();
  const rendered = new Map();

  function pageInfo(p) {
    const c = concepts.get(p);
    if (c) return { kind: 'concept', title: c.title, body: c.body, stripTitle: c.title, concept: c };
    if (bundle.indexes.has(p)) {
      const doc = bundle.indexes.get(p);
      const d = path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p);
      const title = d === '' ? bundleTitle : dirLabel(d);
      return { kind: 'index', title, body: doc.body, stripTitle: d === '' ? null : title, dir: d };
    }
    if (bundle.logs.has(p)) {
      const doc = bundle.logs.get(p);
      const title = firstH1(doc.body) || 'Log';
      return { kind: 'log', title, body: doc.body, stripTitle: title };
    }
    if (bundle.others.has(p)) {
      const doc = bundle.others.get(p);
      report('warning', p, 'Markdown file without a type is not a concept (OKF 3.2)');
      const title = firstH1(doc.body) || path.posix.basename(p, '.md');
      return { kind: 'other', title, body: doc.body, stripTitle: title };
    }
    // Generated listing for a directory without index.md.
    const d = path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p);
    const items = [...concepts.values()]
      .filter((x) => path.posix.dirname(x.path) === (d || '.'))
      .map((x) => `* [${mdText(x.title)}](<${path.posix.basename(x.path)}>) - ${x.description}`);
    const sub = [...dirs]
      .filter((x) => x && (path.posix.dirname(x) === (d || '.')))
      .map((x) => `* [${mdText(dirLabel(x))}](<${path.posix.basename(x)}/index.md>)`);
    return { kind: 'index', title: dirLabel(d), body: [...items, ...sub].join('\n') + '\n', stripTitle: null, dir: d, generated: true };
  }

  for (const p of [...pageSet].sort()) {
    const info = pageInfo(p);
    const sourceIds = new Set((info.concept?.sources ?? []).map((s) => (present(s.id) ? String(s.id) : null)).filter(Boolean));
    // Element ids for the sources panel, unique per page even when ids slug alike.
    const sourceSlugger = new Slugger();
    const sourceAnchors = new Map([...sourceIds].map((id) => [id, `source-${sourceSlugger.slug(slugify(id) || 'source')}`]));
    const out = htmlPath(p);
    const r = renderDoc({
      md,
      file: p,
      outPath: out,
      body: info.body,
      stripTitle: info.stripTitle,
      sourceAnchors,
      shiftHeadings: info.kind === 'index',
      isPage,
      isDir: (d) => dirs.has(d),
    });
    rendered.set(p, { ...info, ...r, out, sourceIds, sourceAnchors });
  }

  // ---- link checks and the bundle graph (SPEC 6.4)
  const backlinks = new Map();
  const addEdge = (from, to) => {
    if (!concepts.has(to) || from === to) return;
    if (!backlinks.has(to)) backlinks.set(to, new Set());
    backlinks.get(to).add(from);
  };
  const levelFor = (p) => (strict && concepts.get(p)?.lifecycle.status !== 'deprecated' ? 'error' : 'warning');

  for (const [p, r] of rendered) {
    for (const l of r.links) {
      const where = l.line ? `${p}:${l.line}` : p;
      if (l.kind === 'outside') {
        report(levelFor(p), where, `link target '${l.href}' resolves outside the bundle`);
        continue;
      }
      if (l.kind !== 'internal' && l.kind !== 'fragment') continue;
      const target = l.target;
      if (l.kind === 'internal' && !fileSet.has(target) && !pageSet.has(target)) {
        report(levelFor(p), where, `broken link '${l.href}': ${target} is not in the bundle`);
        continue;
      }
      if (l.fragment && rendered.has(target) && !rendered.get(target).anchors.has(l.fragment)) {
        report(levelFor(p), where, `broken anchor '${l.href}': no #${l.fragment} in ${target}`);
      }
      addEdge(p, target);
    }
    // Footnote labels must match sources[].id (SPEC 5.1).
    if (r.concept) {
      for (const label of r.footnoteLabels) {
        if (!r.sourceIds.has(label)) report(levelFor(p), p, `footnote [^${label}] has no matching sources[].id`);
      }
    }
  }

  // Path fields: resource, sources[].resource, superseded_by (SPEC 6.2).
  const pathField = (c, value, field) => {
    if (!present(value)) return null;
    if (field === 'sources[].resource' && isScopeDescriptor(value)) return { kind: 'scope', value: String(value) };
    const ref = resolveRef(value, c.path);
    if (ref.kind === 'external') return { kind: 'external', url: ref.url };
    let target = ref.kind === 'internal' ? ref.path : null;
    if (target !== null) {
      // A path field may name a directory, like a link (SPEC 6.1, 6.2).
      if (target === '' || target.endsWith('/')) target = `${target}index.md`;
      else if (!fileSet.has(target) && dirs.has(target)) target = `${target}/index.md`;
    }
    if (target === null || (!fileSet.has(target) && !pageSet.has(target))) {
      report(levelFor(c.path), c.path, `${field} '${value}' is not in the bundle`);
      return { kind: 'missing', value: String(value) };
    }
    addEdge(c.path, target);
    return { kind: 'internal', path: target, fragment: ref.fragment };
  };
  const fields = new Map();
  for (const c of concepts.values()) {
    const fm = c.frontmatter;
    fields.set(c.path, {
      resource: pathField(c, fm.resource, 'resource'),
      supersededBy: pathField(c, fm.superseded_by, 'superseded_by'),
      sources: c.sources.map((s) => ({ ...s, ref: pathField(c, s.resource, 'sources[].resource') })),
    });
    if (present(fm.superseded_by) && c.lifecycle.status !== 'deprecated') {
      report('warning', c.path, 'superseded_by has a meaning only with status: deprecated (OKF 5.4)');
    }
  }

  // ---- navigation tree, ordered by each directory's index.md, then by title
  const childOrder = (d) => {
    const idx = rendered.get(indexFor(d));
    const order = [];
    for (const l of idx?.links ?? []) if (l.kind === 'internal' && !order.includes(l.target)) order.push(l.target);
    return order;
  };
  function navTree(d) {
    const order = childOrder(d);
    const rank = (p) => {
      const i = order.indexOf(p);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    const items = [...concepts.values()].filter((c) => path.posix.dirname(c.path) === (d || '.'));
    // Drafts stay listed (marked); deprecated and unknown statuses are hidden when the
    // directory has current pages (SPEC 5.4: an unknown status is not stable).
    const listed = (c) => c.lifecycle.current || c.lifecycle.status === 'draft';
    const hasCurrent = items.some(listed);
    const shown = items
      .filter((c) => !hasCurrent || listed(c))
      .sort((a, b) => rank(a.path) - rank(b.path) || a.title.localeCompare(b.title));
    const sub = [...dirs]
      .filter((x) => x && path.posix.dirname(x) === (d || '.'))
      .sort((a, b) => rank(indexFor(a)) - rank(indexFor(b)) || a.localeCompare(b))
      .map((x) => navTree(x));
    return { dir: d, label: dirLabel(d), concepts: shown, sub, current: hasCurrent || sub.some((s) => s.current) };
  }
  const tree = navTree('');

  function renderNav(node, from, first = '') {
    const link = (p, label, cls = '') => {
      const active = p === from ? ' aria-current="page"' : '';
      return `<a href="${relUrl(htmlPath(from), htmlPath(p))}"${active}${cls ? ` class="${cls}"` : ''}>${esc(label)}</a>`;
    };
    const items = node.concepts.map(
      (c) => `<li>${link(c.path, c.title, c.lifecycle.current ? '' : 'deprecated')}</li>`,
    );
    if (first) items.unshift(`<li>${first}</li>`);
    for (const s of node.sub) {
      const inside = from.startsWith(`${s.dir}/`);
      const open = inside || s.current ? ' open' : '';
      // The summary only toggles; the directory's index page is the first entry inside.
      items.push(
        `<li><details${open}><summary>${esc(s.label)}</summary>${renderNav(s, from, link(indexFor(s.dir), 'Overview', 'overview'))}</details></li>`,
      );
    }
    return `<ul>${items.join('')}</ul>`;
  }

  // Tag anchors on tags.html, unique even when two tags slug alike.
  const tagIds = new Map();
  {
    const tagSlugger = new Slugger();
    const all = [...new Set([...concepts.values()].flatMap((c) => c.tags))].sort((a, b) => a.localeCompare(b));
    for (const t of all) tagIds.set(t, `tag-${tagSlugger.slug(slugify(t) || 'tag')}`);
  }
  // A directory's description is the text its parent index gives it.
  function dirDescription(d) {
    if (d === undefined || d === '') return '';
    const parent = path.posix.dirname(d) === '.' ? '' : path.posix.dirname(d);
    const idx = bundle.indexes.get(indexFor(parent));
    if (!idx) return '';
    for (const line of idx.body.split(/\r?\n/)) {
      const m = /^\s*[*-]\s+\[[^\]]*\]\(<?([^)>\s]+)>?\)\s+-\s+(.+)$/.exec(line);
      if (!m) continue;
      const ref = resolveRef(m[1], indexFor(parent));
      if (ref.kind === 'internal' && (ref.path === indexFor(d) || ref.path === `${d}/`)) return m[2].trim();
    }
    return '';
  }

  // ---- page assembly
  const site = { tags: new Map(), search: [], manifest: [] };
  const githubUrl = (p, mode = 'blob') => `${repoUrl}/${mode}/${branch}/${repoPath}/${p}`;

  function link(from, ref, label) {
    if (!ref) return esc(label);
    if (ref.kind === 'external') {
      return SAFE_URL.test(ref.url) ? `<a class="external" rel="noopener" href="${esc(ref.url)}">${esc(label)}</a>` : esc(label);
    }
    if (ref.kind === 'internal') {
      const out = isPage(ref.path) ? htmlPath(ref.path) : ref.path;
      const frag = ref.fragment ? `#${encodeURIComponent(ref.fragment)}` : '';
      return `<a href="${relUrl(from, out)}${frag}">${esc(label)}</a>`;
    }
    return esc(label);
  }

  // GitHub links into this repository read better as repository paths.
  const repoPrefix = new RegExp(`^${repoUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(?:blob|tree)/[^/]+/`);
  const shortLabel = (ref) => (ref.url ? ref.url.replace(repoPrefix, '') : ref.path ?? ref.value);

  const TIER_HELP = {
    unverified: 'No current verification event: nobody has confirmed this content since it was last generated.',
    'machine-confirmed': 'A process or agent confirmed this content after its last change.',
    'human-reviewed': 'A person confirmed this content after its last change.',
  };

  function conceptHeader(r, from) {
    const c = r.concept;
    const fm = c.frontmatter;
    const f = freshness(fm, now);
    const facts = [];
    facts.push(`<div><dt>Status</dt><dd><span class="badge status-${esc(slugify(c.lifecycle.status))}">${esc(c.lifecycle.status)}</span></dd></div>`);
    facts.push(
      `<div><dt>Trust</dt><dd><span class="badge tier-${c.trust.tier}" title="${esc(TIER_HELP[c.trust.tier])}">${c.trust.tier}</span></dd></div>`,
    );
    const freshText = {
      none: 'no review date',
      fresh: `fresh until ${fmtDate(f.value)}`,
      stale: `stale since ${fmtDate(f.value)}`,
      malformed: `malformed stale_after: ${f.value}`,
    }[f.state];
    facts.push(`<div><dt>Freshness</dt><dd><span class="badge fresh-${f.state}">${esc(freshText)}</span></dd></div>`);
    const gen = generatedOf(fm);
    if (gen) {
      const at = present(gen.at) ? ` on <time datetime="${esc(String(gen.at))}">${esc(fmtDate(gen.at))}</time>` : '';
      facts.push(`<div><dt>Generated</dt><dd><code>${esc(String(gen.by))}</code>${at}</dd></div>`);
    }
    if (c.trust.current.length) {
      facts.push(
        `<div><dt>Verified</dt><dd>${c.trust.current.map((e) => `<code>${esc(e.by)}</code> on ${esc(fmtDate(e.at))}`).join(', ')}</dd></div>`,
      );
    }
    const res = fields.get(c.path).resource;
    if (res) facts.push(`<div><dt>Describes</dt><dd>${link(from, res, shortLabel(res))}</dd></div>`);
    if (c.tags.length) {
      const tags = c.tags.map((t) => `<a class="tag" href="${relUrl(from, 'tags.html')}#${esc(tagIds.get(t))}">${esc(t)}</a>`);
      facts.push(`<div><dt>Tags</dt><dd>${tags.join(' ')}</dd></div>`);
    }
    return `<header class="concept-head">
<p class="eyebrow"><span class="type">${esc(c.type)}</span> <span class="concept-id">${esc(c.id)}</span></p>
<h1${r.titleId ? ` id="${esc(r.titleId)}"` : ''}>${esc(c.title)}</h1>
${c.description ? `<p class="lead">${esc(c.description)}</p>` : ''}
<dl class="facts">${facts.join('')}</dl>
</header>`;
  }

  function banners(r, from) {
    const c = r.concept;
    if (!c) return '';
    const out = [];
    const st = c.lifecycle.status;
    if (st === 'deprecated') {
      const sup = fields.get(c.path).supersededBy;
      const target = sup?.kind === 'internal' ? concepts.get(sup.path) : null;
      const repl = sup ? ` It was replaced by ${link(from, sup, target ? target.title : sup.path ?? sup.url ?? sup.value)}.` : '';
      out.push(`<div class="banner banner-deprecated" role="note"><strong>Deprecated.</strong> This page is kept for links and history and is not current.${repl}</div>`);
    } else if (st === 'draft') {
      out.push('<div class="banner banner-draft" role="note"><strong>Draft.</strong> Not yet reviewed and possibly incomplete.</div>');
    } else if (!c.lifecycle.known) {
      out.push(`<div class="banner banner-draft" role="note"><strong>Status: ${esc(st)}.</strong> This is not a status OKF defines, so the page is not treated as current.</div>`);
    }
    const f = freshness(c.frontmatter, now);
    if (f.state === 'stale') out.push(`<div class="banner banner-stale" role="note"><strong>Needs review.</strong> This page passed its review date (${esc(fmtDate(f.value))}). Stale does not mean wrong, only that it should be checked again.</div>`);
    if (f.state === 'malformed') out.push(`<div class="banner banner-stale" role="note"><strong>Malformed review date.</strong> <code>stale_after: ${esc(f.value)}</code> can't be read, so this page is not treated as fresh.</div>`);
    return out.join('\n');
  }

  function sourcesPanel(r, from) {
    const c = r.concept;
    if (!c || !c.sources.length) return '';
    const window = c.frontmatter.usage_window;
    const items = fields.get(c.path).sources.map((s) => {
      const id = present(s.id) ? String(s.id) : null;
      const label = present(s.title) ? String(s.title) : String(s.resource);
      const kind = { external: 'external', internal: 'in this bundle', scope: 'scope', missing: 'not found' }[s.ref?.kind] ?? '';
      const signals = [];
      if (present(s.author)) signals.push(`by <code>${esc(String(s.author))}</code>`);
      if (present(s.last_modified)) signals.push(`changed ${esc(fmtDate(s.last_modified))}`);
      if (present(s.usage_count)) {
        const w = s.usage_window ?? window;
        const span = w && typeof w === 'object' && present(w.from) ? ` between ${esc(fmtDate(w.from))} and ${esc(fmtDate(w.to))}` : '';
        signals.push(`used ${esc(String(s.usage_count))} times${span}`);
      }
      return `<li${id ? ` id="${esc(r.sourceAnchors.get(id))}"` : ''}>${id ? `<code class="src-id">${esc(id)}</code> ` : ''}${link(from, s.ref, label)} <span class="src-kind">${esc(kind)}</span>${signals.length ? `<span class="src-signals">${signals.join(' · ')}</span>` : ''}</li>`;
    });
    return `<section class="sources" aria-labelledby="okf-sources-title"><h2 id="okf-sources-title">Sources</h2><ol>${items.join('')}</ol></section>`;
  }

  function historyPanel(r) {
    const h = r.concept?.trust.history ?? [];
    if (!h.length) return '';
    return `<section class="history"><h2>Earlier verification</h2><p>These checks happened before the last change to this page, so they don't count toward its trust tier.</p><ul>${h.map((e) => `<li><code>${esc(e.by)}</code> on ${esc(fmtDate(e.at))}</li>`).join('')}</ul></section>`;
  }

  function backlinksPanel(p, from) {
    const set = backlinks.get(p);
    if (!set || !set.size) return '';
    const items = [...set]
      .filter((x) => concepts.has(x))
      .map((x) => concepts.get(x))
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((x) => `<li><a href="${relUrl(from, htmlPath(x.path))}">${esc(x.title)}</a> <span class="type-mini">${esc(x.type)}</span></li>`);
    if (!items.length) return '';
    return `<section class="backlinks"><h2>Linked from</h2><ul>${items.join('')}</ul></section>`;
  }

  function breadcrumbs(p, from) {
    const parts = path.posix.dirname(p) === '.' ? [] : path.posix.dirname(p).split('/');
    const crumbs = [`<a href="${relUrl(from, 'index.html')}">Home</a>`];
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      const idx = indexFor(acc);
      if (idx === p) break;
      crumbs.push(`<a href="${relUrl(from, htmlPath(idx))}">${esc(dirLabel(acc))}</a>`);
    }
    return p === 'index.md' ? '' : `<nav class="crumbs" aria-label="Breadcrumbs">${crumbs.join('<span aria-hidden="true"> / </span>')}</nav>`;
  }

  function toc(r) {
    const hs = r.headings.filter((h) => h.level >= 2 && h.level <= 3);
    if (hs.length < 2) return '';
    return `<aside class="toc" aria-label="On this page"><p>On this page</p><ul>${hs
      .map((h) => `<li class="l${h.level}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`)
      .join('')}</ul></aside>`;
  }

  function shell({ p, r, main }) {
    const from = r.out;
    const root = relUrl(from, 'index.html').replace(/index\.html$/, '') || './';
    const title = p === 'index.md' ? bundleTitle : `${r.title} · ${bundleTitle}`;
    const description =
      r.concept?.description ||
      (p === 'index.md' ? String(meta.description ?? '') : '') ||
      (r.kind === 'index' ? dirDescription(r.dir) || `Pages in ${r.title}, part of ${bundleTitle}.` : '') ||
      (r.kind === 'tags' ? `Concepts in ${bundleTitle}, grouped by tag.` : '') ||
      (r.kind === 'log' ? `History of changes to ${bundleTitle}.` : '');
    const rawLink = fileSet.has(p) ? `<a href="${relUrl(from, p)}" type="text/markdown">Markdown source</a> · <a class="external" rel="noopener" href="${esc(githubUrl(p))}">View on GitHub</a> · <a class="external" rel="noopener" href="${esc(githubUrl(p, 'edit'))}">Edit</a>` : '';
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
<meta name="okf-root" content="${esc(root)}">
<meta name="generator" content="nih-reporter-mcp docs-site (OKF ${esc(String(meta.okf_version ?? ''))})">
${fileSet.has(p) ? `<link rel="alternate" type="text/markdown" href="${relUrl(from, p)}">` : ''}
<link rel="stylesheet" href="${root}assets/site.css">
<script defer src="${root}assets/site.js"></script>
</head>
<body class="kind-${r.kind}">
<a class="skip" href="#okf-main">Skip to content</a>
<header class="topbar">
<button class="nav-toggle" type="button" aria-controls="okf-sidebar" aria-expanded="false" aria-label="Menu">☰</button>
<a class="brand" href="${root}index.html">${esc(bundleTitle)}</a>
<div class="search" role="search">
<input id="okf-search" type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off">
<ol id="okf-search-results" hidden></ol>
</div>
<a class="gh external" rel="noopener" href="${esc(repoUrl)}">GitHub</a>
</header>
<div class="layout">
<nav class="sidebar" id="okf-sidebar" aria-label="Documentation">
<a class="home${p === 'index.md' ? ' active' : ''}"${p === 'index.md' ? ' aria-current="page"' : ''} href="${root}index.html">Home</a>
${renderNav(tree, p)}
<p class="nav-extra"><a href="${root}tags.html">Tags</a>${pageSet.has('log.md') ? ` · <a href="${root}log.html">History</a>` : ''}</p>
</nav>
<main id="okf-main">
<article>
${breadcrumbs(p, from)}
${main}
</article>
${rawLink ? `<footer class="page-foot">${rawLink}</footer>` : ''}
</main>
${toc(r)}
</div>
<footer class="sitefoot">
<p>${present(meta.license) ? `Licensed ${esc(String(meta.license))}. ` : ''}An <a class="external" rel="noopener" href="https://github.com/open-knowledge-format/open-knowledge-format">Open Knowledge Format</a> v${esc(String(meta.okf_version ?? '?'))} bundle. Machine-readable: <a href="${root}bundle.json">bundle.json</a>.</p>
</footer>
</body>
</html>
`;
  }

  if (outDir) {
    await assertSafeOutDir(path.resolve(outDir), path.resolve(bundleDir));
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
  }

  const writes = [];
  for (const [p, r] of rendered) {
    const from = r.out;
    let main;
    if (r.concept) {
      main = `${banners(r, from)}
${conceptHeader(r, from)}
<div class="body">${r.html}</div>
${sourcesPanel(r, from)}
${historyPanel(r)}
${backlinksPanel(p, from)}`;
    } else if (p === 'index.md') {
      const count = [...concepts.values()];
      const current = count.filter((c) => c.lifecycle.current).length;
      main = `<header class="concept-head home-head">
<p class="eyebrow"><span class="type">OKF ${esc(String(meta.okf_version ?? ''))} bundle</span></p>
<h1${r.titleId ? ` id="${esc(r.titleId)}"` : ''}>${esc(bundleTitle)}</h1>
${present(meta.description) ? `<p class="lead">${esc(String(meta.description))}</p>` : ''}
<p class="stats">${count.length} concepts, ${current} current · <a href="tags.html">browse by tag</a>${pageSet.has('log.md') ? ' · <a href="log.html">history</a>' : ''}</p>
</header>
<div class="body index-body">${r.html}</div>`;
    } else {
      main = `<header class="concept-head"><h1${r.titleId ? ` id="${esc(r.titleId)}"` : ''}>${esc(r.title)}</h1></header>
<div class="body${r.kind === 'index' ? ' index-body' : ''}">${r.html}</div>`;
    }
    if (outDir) writes.push(writeOut(outDir, from, shell({ p, r, main })));

    if (r.concept) {
      const c = r.concept;
      for (const t of c.tags) {
        if (!site.tags.has(t)) site.tags.set(t, []);
        site.tags.get(t).push(c);
      }
      const f = freshness(c.frontmatter, now);
      site.search.push({ u: relUrl('index.html', from), t: c.title, d: c.description, y: c.type, g: c.tags, s: c.lifecycle.status, x: r.text.slice(0, 6000) });
      site.manifest.push({
        id: c.id,
        path: c.path,
        url: relUrl('index.html', from),
        type: c.type,
        title: c.title,
        description: c.description,
        tags: c.tags,
        status: c.lifecycle.status,
        superseded_by: present(c.frontmatter.superseded_by) ? String(c.frontmatter.superseded_by) : null,
        trust_tier: c.trust.tier,
        freshness: f.state,
        stale_after: f.value ?? null,
        generated: generatedOf(c.frontmatter),
        verified: c.trust.current,
        sources: c.sources.map((s) => ({ id: s.id ?? null, resource: String(s.resource), title: s.title ?? null })),
        links_to: [
          ...new Set(
            r.links.filter((l) => l.kind === 'internal' && concepts.has(l.target) && l.target !== p).map((l) => l.target.replace(/\.md$/, '')),
          ),
        ],
      });
    } else if (r.kind !== 'other') {
      site.search.push({ u: relUrl('index.html', from), t: r.title, d: '', y: r.kind === 'log' ? 'History' : 'Index', g: [], s: 'stable', x: r.text.slice(0, 3000) });
    }
  }

  if (outDir) {
    // Tags page.
    const tagsMain = `<header class="concept-head"><h1>Tags</h1><p class="lead">Every tag used in the bundle, with the concepts that carry it.</p></header>
<div class="body">${[...site.tags.keys()]
      .sort((a, b) => a.localeCompare(b))
      .map((t) => {
        const list = site.tags
          .get(t)
          .sort((a, b) => a.title.localeCompare(b.title))
          .map(
            (c) =>
              `<li><a href="${relUrl('tags.html', htmlPath(c.path))}"${c.lifecycle.current ? '' : ' class="deprecated"'}>${esc(c.title)}</a> <span class="type-mini">${esc(c.type)}</span></li>`,
          );
        return `<h2 id="${esc(tagIds.get(t))}">${esc(t)} <span class="count">${list.length}</span></h2><ul>${list.join('')}</ul>`;
      })
      .join('\n')}</div>`;
    const tagsPage = { out: 'tags.html', title: 'Tags', kind: 'tags', headings: [], titleId: null };
    writes.push(writeOut(outDir, 'tags.html', shell({ p: 'tags.md', r: tagsPage, main: tagsMain })));

    writes.push(writeOut(outDir, 'search-index.json', JSON.stringify(site.search)));
    writes.push(
      writeOut(
        outDir,
        'bundle.json',
        JSON.stringify(
          {
            okf_version: meta.okf_version ?? null,
            title: meta.title ?? null,
            description: meta.description ?? null,
            license: meta.license ?? null,
            built_at: now.toISOString(),
            concepts: site.manifest.sort((a, b) => a.id.localeCompare(b.id)),
          },
          null,
          2,
        ),
      ),
    );
    writes.push(writeOut(outDir, '.nojekyll', ''));
    // The raw bundle (Markdown and assets) sits next to the HTML.
    for (const f of bundle.files) {
      writes.push(
        mkdir(path.dirname(path.join(outDir, f)), { recursive: true }).then(() => cp(path.join(bundleDir, f), path.join(outDir, f))),
      );
    }
    for (const a of ['site.css', 'site.js']) {
      writes.push(
        mkdir(path.join(outDir, 'assets'), { recursive: true }).then(() =>
          cp(path.join(HERE, 'assets', a), path.join(outDir, 'assets', a)),
        ),
      );
    }
    await Promise.all(writes);
  }

  return { errors, warnings, pages: [...rendered.keys()], concepts: site.manifest };
}

async function writeOut(outDir, rel, content) {
  const file = path.join(outDir, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function main() {
  const { values } = parseArgs({
    options: {
      bundle: { type: 'string', default: 'docs' },
      out: { type: 'string', default: '_site' },
      strict: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      now: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log('Usage: node scripts/docs-site/build.mjs [--bundle docs] [--out _site] [--strict] [--check] [--now ISO]');
    console.log('  --strict  treat broken links, anchors and footnote labels in current concepts as errors');
    console.log('  --check   validate only; write nothing (implies --strict)');
    return;
  }
  const now = values.now ? parseTimestamp(values.now) : new Date();
  if (!now) throw new Error(`--now must be an RFC 3339 date-time or a date: ${values.now}`);
  const result = await buildSite({
    bundleDir: path.resolve(values.bundle),
    outDir: values.check ? null : path.resolve(values.out),
    now,
    strict: values.strict || values.check,
  });
  for (const w of result.warnings) console.error(`warning: ${w}`);
  for (const e of result.errors) console.error(`error: ${e}`);
  console.error(
    `${result.pages.length} pages, ${result.concepts.length} concepts: ${result.errors.length} errors, ${result.warnings.length} warnings` +
      (values.check ? '' : ` -> ${path.relative(process.cwd(), path.resolve(values.out)) || '.'}`),
  );
  if (result.errors.length) process.exitCode = 1;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
