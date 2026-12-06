import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSite } from '../../scripts/docs-site/build.mjs';
import { freshness, isScopeDescriptor, lifecycle, parseTimestamp, resolveRef, splitFrontmatter, trustTier } from '../../scripts/docs-site/okf.mjs';
import { Slugger, relUrl, slugify } from '../../scripts/docs-site/render.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOW = new Date('2026-12-05T12:00:00Z');

async function writeBundle(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

async function listHtml(dir, rel = '') {
  const out = [];
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listHtml(dir, r)));
    else if (r.endsWith('.html')) out.push(r);
  }
  return out;
}

describe('okf helpers', () => {
  it('computes trust tiers from current verification events only', () => {
    const gen = { by: 'agent/1', at: '2026-06-01T00:00:00Z' };
    expect(trustTier({}).tier).toBe('unverified');
    expect(trustTier({ generated: gen }).tier).toBe('unverified');
    expect(trustTier({ generated: gen, verified: { by: 'human:ann', at: '2026-06-02T00:00:00Z' } }).tier).toBe('human-reviewed');
    expect(trustTier({ generated: gen, verified: [{ by: 'process:ci', at: '2026-06-01T00:00:00Z' }] }).tier).toBe('machine-confirmed');
    expect(trustTier({ generated: gen, verified: [{ by: 'team:docs', at: '2026-06-03T00:00:00Z' }] }).tier).toBe('machine-confirmed');
    // A human review before the last change is history, not current.
    const old = trustTier({ generated: gen, verified: [{ by: 'human:ann', at: '2026-05-01T00:00:00Z' }] });
    expect(old.tier).toBe('unverified');
    expect(old.history).toHaveLength(1);
    // Without generated, every event is current; events missing by/at are ignored.
    expect(trustTier({ verified: [{ by: 'human:ann', at: '2020-01-01T00:00:00Z' }] }).tier).toBe('human-reviewed');
    expect(trustTier({ generated: gen, verified: [{ by: 'human:ann' }] }).tier).toBe('unverified');
    // generated without its REQUIRED by is ignored, so every event is current.
    expect(trustTier({ generated: { at: '2026-12-01T00:00:00Z' }, verified: { by: 'human:a', at: '2026-01-01' } }).tier).toBe('human-reviewed');
  });

  it('accepts only RFC 3339 date-times and full-dates as timestamps', () => {
    expect(parseTimestamp('2027-01-01')?.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(parseTimestamp('2027-01-01T05:00:00+02:00')?.toISOString()).toBe('2027-01-01T03:00:00.000Z');
    for (const bad of ['review in 2027', '2027-01-01T00:00:00', '1', '2027-02-30', 'next spring']) {
      expect(parseTimestamp(bad), bad).toBeNull();
      expect(freshness({ stale_after: bad }, NOW).state, bad).toBe('malformed');
    }
  });

  it('treats any value with whitespace as a scope descriptor', () => {
    expect(isScopeDescriptor('team:docs dashboards')).toBe(true);
    expect(isScopeDescriptor('https://x.test/a')).toBe(false);
    expect(isScopeDescriptor('/a.md')).toBe(false);
  });

  it('decides freshness from stale_after only and never treats a malformed value as fresh', () => {
    expect(freshness({}, NOW).state).toBe('none');
    expect(freshness({ stale_after: '' }, NOW).state).toBe('none');
    expect(freshness({ stale_after: '2027-01-01T00:00:00Z' }, NOW).state).toBe('fresh');
    expect(freshness({ stale_after: '2026-12-05T12:00:00Z' }, NOW).state).toBe('stale');
    expect(freshness({ stale_after: 'next spring' }, NOW).state).toBe('malformed');
  });

  it('treats a missing status as stable and an unknown one as not current', () => {
    expect(lifecycle({})).toMatchObject({ status: 'stable', current: true });
    expect(lifecycle({ status: 'deprecated' })).toMatchObject({ current: false, known: true });
    expect(lifecycle({ status: 'retired' })).toMatchObject({ current: false, known: false });
  });

  it('resolves links per OKF section 6', () => {
    expect(resolveRef('https://x.test/a.md', 'a/b.md')).toEqual({ kind: 'external', url: 'https://x.test/a.md' });
    expect(resolveRef('/c/d.md#e', 'a/b.md')).toEqual({ kind: 'internal', path: 'c/d.md', fragment: 'e' });
    expect(resolveRef('../c.md', 'a/b.md')).toEqual({ kind: 'internal', path: 'c.md', fragment: '' });
    expect(resolveRef('my%20file.md', 'a/b.md')).toEqual({ kind: 'internal', path: 'a/my file.md', fragment: '' });
    expect(resolveRef('../../x.md', 'a/b.md').kind).toBe('outside');
    expect(resolveRef('#top', 'a/b.md')).toEqual({ kind: 'fragment', fragment: 'top' });
  });

  it('parses frontmatter with unique keys and the YAML 1.2 core schema', () => {
    expect(splitFrontmatter('---\nokf_version: "0.3"\nx: yes\n---\nbody').frontmatter).toEqual({ okf_version: '0.3', x: 'yes' });
    expect(splitFrontmatter('---\na: 1\na: 2\n---\n').error).toMatch(/invalid YAML/);
    expect(splitFrontmatter('no frontmatter').frontmatter).toBeNull();
    expect(splitFrontmatter('---\n---\nbody')).toMatchObject({ frontmatter: {}, body: 'body', error: null });
  });

  it('slugs headings the way GitHub does', () => {
    expect(slugify('✅ Phase 1 - COMPLETE')).toBe('-phase-1---complete');
    expect(slugify('Errors & retries')).toBe('errors--retries');
    const s = new Slugger();
    expect(['Foo', 'Foo', 'Foo-1', 'Foo'].map((x) => s.slug(x))).toEqual(['foo', 'foo-1', 'foo-1-1', 'foo-2']);
    // Same character classes as github-slugger.
    expect(slugify('x² y')).toBe('x-y');
    expect(slugify('Step ½')).toBe('step-');
    expect(slugify('Ⓐ circled')).toBe('ⓐ-circled');
    expect(slugify('snake_case')).toBe('snake_case');
  });

  it('makes page-relative URLs', () => {
    expect(relUrl('tools/a.html', 'index.html')).toBe('../index.html');
    expect(relUrl('index.html', 'tools/a.html')).toBe('tools/a.html');
    expect(relUrl('tools/a.html', 'tools/a.html')).toBe('a.html');
  });
});

describe('buildSite on a fixture bundle', () => {
  let root;
  let out;
  let result;
  const read = (rel) => readFile(path.join(out, rel), 'utf8');

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'okf-bundle-'));
    out = await mkdtemp(path.join(tmpdir(), 'okf-site-'));
    await writeBundle(root, {
      'index.md': '---\nokf_version: "0.3"\ntitle: Fixture\ndescription: A test bundle.\nlicense: MIT\n---\n\n# Start here\n\n* [Alpha](a/alpha.md) - first\n',
      'log.md': '# History\n\n## 2026-12-05\n\n* Created.\n',
      'a/index.md': '# Section A\n\n* [Alpha](alpha.md) - first\n',
      'a/alpha.md': [
        '---',
        'type: Guide',
        'title: Alpha',
        'description: The alpha concept.',
        'tags: [one, two]',
        'generated: { by: "agent/1", at: "2026-06-01T00:00:00Z" }',
        'verified:',
        '  - { by: "human:ann", at: "2026-06-02T00:00:00Z" }',
        'sources:',
        '  - id: gh-readme',
        '    resource: https://github.com/o/r/blob/main/README.md',
        '    title: README',
        '    author: "team:docs"',
        '    usage_count: 12',
        '  - id: beta-src',
        '    resource: /b/beta.md',
        '  - resource: all queries in project X',
        '---',
        '',
        '# Alpha',
        '',
        'A claim.[^gh-readme] Another.[^beta-src] Again.[^gh-readme]',
        '',
        'Links: [beta](/b/beta.md#details), [rel](../b/beta.md), [dir](../b/), [bare dir](/b), [asset](../b/data.json),',
        '[external md](https://github.com/o/r/blob/main/CHANGELOG.md), [top](#links).',
        '',
        '## Links',
        '',
        '[^gh-readme]: README',
        '[^beta-src]: Beta',
        '',
      ].join('\n'),
      'b/beta.md':
        '---\ntype: Reference\ntitle: Beta\ngenerated: { by: "agent/1", at: "2026-06-01T00:00:00Z" }\nverified: [{ by: "human:ann", at: "2026-05-01T00:00:00Z" }, { by: "process:ci", at: "2026-06-05T00:00:00Z" }]\nstale_after: "2026-07-01T00:00:00Z"\n---\n\n# Not the title\n\n## Details\n\nText.\n',
      'b/data.json': '{"ok":true}\n',
      'b/old.md':
        '---\ntype: Reference\ntitle: Old\nstatus: deprecated\nsuperseded_by: /b/beta.md\nstale_after: whenever\n---\n\nSee [gone](#nope) and [missing](missing.md).\n',
      'b/draft.md': '---\ntype: Reference\ntitle: Draft page\nstatus: draft\n---\n\nWork in progress.\n',
      'notes.md': '# Not a concept\n',
      'c/setup.md': '---\ntype: Guide\ntitle: Setup\nresource: /b/\n---\n\n# Setup\n\n## Setup\n\nSee [again](#setup-1), [beta](../b/beta.md) and [beta again](../b/beta.md#details). Notes.[^A-b][^a-b]\n\n[^A-b]: one\n[^a-b]: two\n',
      'c/odd.md': '---\ntype: Reference\ntitle: Odd\nstatus: retired\ngenerated: { at: "2026-12-01T00:00:00Z" }\nsources:\n  - resource: team:docs dashboards\n---\n\nText.\n',
    });
    result = await buildSite({ bundleDir: root, outDir: out, now: NOW, strict: true });
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  });

  it('reports broken links in deprecated concepts as warnings, not errors', () => {
    // c/setup.md has footnotes without matching sources; everything else is clean.
    expect(result.errors.every((e) => e.startsWith('c/setup.md') && e.includes('footnote'))).toBe(true);
    expect(result.errors).toHaveLength(2);
    expect(result.warnings.some((w) => w.includes('b/old.md') && w.includes('#nope'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('b/old.md') && w.includes('missing.md'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('notes.md') && w.includes('not a concept'))).toBe(true);
  });

  it('fails strict builds on broken links and unmatched footnotes in current concepts', async () => {
    const bad = await mkdtemp(path.join(tmpdir(), 'okf-bad-'));
    try {
      await writeBundle(bad, {
        'index.md': '---\nokf_version: "0.3"\ntitle: Bad\n---\n',
        'c.md': '---\ntype: Guide\ntitle: C\n---\n\n[x](nope.md) [y](#nope) z[^ghost]\n\n[^ghost]: ghost\n',
      });
      const strict = await buildSite({ bundleDir: bad, outDir: null, now: NOW, strict: true });
      expect(strict.errors).toHaveLength(3);
      const lax = await buildSite({ bundleDir: bad, outDir: null, now: NOW });
      expect(lax.errors).toEqual([]);
      expect(lax.warnings).toHaveLength(3);
      // A page that would overwrite a generated file is an error.
      await writeBundle(bad, { 'tags.md': '---\ntype: Guide\ntitle: Tags\n---\n' });
      const clash = await buildSite({ bundleDir: bad, outDir: null, now: NOW });
      expect(clash.errors.some((e) => e.startsWith('tags.md') && e.includes('collides'))).toBe(true);
    } finally {
      await rm(bad, { recursive: true, force: true });
    }
  });

  it('keeps GitHub heading ids when the title H1 is dropped, and gives index pages one h1', async () => {
    const setup = await read('c/setup.html');
    expect(setup).toContain('<h1 id="setup">Setup</h1>');
    expect(setup).toContain('id="setup-1"');
    expect(result.errors.some((e) => e.includes('#setup-1'))).toBe(false);
    for (const f of ['index.html', 'a/index.html']) expect((await read(f)).match(/<h1[ >]/g), f).toHaveLength(1);
    expect(await read('index.html')).toContain('<h2 id="start-here">');
  });

  it('gives colliding footnote labels, tags and sources distinct ids', async () => {
    const setup = await read('c/setup.html');
    const ids = [...setup.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(setup).toContain('id="fn-a-b"');
    expect(setup).toContain('id="fn-a-b-1"');
  });

  it('resolves path fields that name a directory, and treats unknown statuses as not current', async () => {
    expect(result.errors.concat(result.warnings).some((w) => w.includes("resource '/b/'"))).toBe(false);
    expect(await read('c/setup.html')).toContain('href="../b/index.html"');
    const odd = await read('c/odd.html');
    expect(odd).toContain('not a status OKF defines');
    expect(odd).toContain('tier-unverified'); // no verified events at all
    expect(odd).toContain('<span class="src-kind">scope</span>');
    expect(result.warnings.some((w) => w.includes('c/odd.md') && w.includes('generated without by'))).toBe(true);
    // 6 concepts: deprecated old, draft and retired odd are not current.
    expect(await read('index.html')).toContain('6 concepts, 3 current');
  });

  it('never nests a link inside a nav summary, and marks the current page', async () => {
    const home = await read('index.html');
    expect(home).not.toMatch(/<summary>[^<]*<a /);
    expect(home).toMatch(/class="home active" aria-current="page"/);
    expect(home).toContain('class="overview"');
  });

  it('dedupes links_to and leaves out self-links', async () => {
    const manifest = JSON.parse(await read('bundle.json'));
    expect(manifest.concepts.find((c) => c.id === 'c/setup').links_to).toEqual(['b/beta']);
  });

  it('rewrites in-bundle links to page-relative .html and leaves external .md URLs alone', async () => {
    const html = await read('a/alpha.html');
    expect(html).toContain('href="../b/beta.html#details"');
    expect(html).toContain('href="../b/beta.html"');
    const body = html.slice(html.indexOf('<div class="body">'), html.indexOf('<section class="sources"'));
    expect(body.match(/href="\.\.\/b\/index\.html"/g)).toHaveLength(2);
    expect(html).toContain('href="../b/data.json"');
    expect(html).toContain('href="https://github.com/o/r/blob/main/CHANGELOG.md"');
    expect(html).toContain('href="https://github.com/o/r/blob/main/README.md"');
    expect(html).toContain('href="#links"');
  });

  it('emits no root-absolute URLs, so the site works under a subpath', async () => {
    for (const f of await listHtml(out)) {
      const html = await read(f);
      expect(html, f).not.toMatch(/(?:href|src)="\/(?!\/)/);
    }
  });

  it('shows trust, sources with credibility signals and footnotes joined to sources', async () => {
    const html = await read('a/alpha.html');
    expect(html).toContain('tier-human-reviewed');
    expect(html).toContain('id="source-gh-readme"');
    expect(html).toContain('href="#source-gh-readme"');
    expect(html).toContain('id="fnref-gh-readme:1"');
    expect(html).toContain('used 12 times');
    expect(html).toContain('<code>team:docs</code>');
    expect(html).toContain('all queries in project X');
    // The leading H1 repeats the title, so it is dropped.
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
  });

  it('shows machine-confirmed, stale, deprecated, draft and malformed states', async () => {
    const beta = await read('b/beta.html');
    expect(beta).toContain('tier-machine-confirmed');
    expect(beta).toContain('stale since 2026-07-01');
    expect(beta).toContain('Earlier verification');
    expect(beta).toContain('Not the title'); // an H1 that differs from the title is kept
    expect(beta).toContain('Linked from');
    const old = await read('b/old.html');
    expect(old).toContain('banner-deprecated');
    expect(old).toContain('href="beta.html">Beta</a>');
    expect(old).toContain('Malformed review date');
    expect(await read('b/draft.html')).toContain('banner-draft');
  });

  it('writes the raw bundle, a manifest, tags, a search index and a generated directory index', async () => {
    expect(await read('a/alpha.md')).toContain('type: Guide');
    expect(await read('b/data.json')).toContain('"ok":true');
    const manifest = JSON.parse(await read('bundle.json'));
    expect(manifest.okf_version).toBe('0.3');
    const alpha = manifest.concepts.find((c) => c.id === 'a/alpha');
    expect(alpha).toMatchObject({ trust_tier: 'human-reviewed', status: 'stable', tags: ['one', 'two'] });
    expect(alpha.links_to).toContain('b/beta');
    expect(manifest.concepts.find((c) => c.id === 'b/old')).toMatchObject({ status: 'deprecated', freshness: 'malformed' });
    expect(await read('tags.html')).toContain('id="tag-one"');
    const search = JSON.parse(await read('search-index.json'));
    expect(search.some((d) => d.u === 'a/alpha.html')).toBe(true);
    expect(await read('b/index.html')).toContain('href="beta.html"');
  });
});

describe('output directory safety', () => {
  it('refuses to delete the bundle, its parents or a directory it did not write', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'okf-guard-'));
    try {
      const bundle = path.join(root, 'docs');
      await writeBundle(bundle, { 'index.md': '---\nokf_version: "0.3"\ntitle: G\n---\n', 'a.md': '---\ntype: Guide\ntitle: A\n---\n' });
      await writeBundle(root, { 'src/keep.js': 'keep\n' });
      for (const out of [bundle, root, path.join(bundle, 'site'), path.join(root, 'src')]) {
        await expect(buildSite({ bundleDir: bundle, outDir: out, now: NOW }), out).rejects.toThrow(/refusing/);
      }
      expect(await readFile(path.join(bundle, 'a.md'), 'utf8')).toContain('title: A');
      expect(await readFile(path.join(root, 'src/keep.js'), 'utf8')).toBe('keep\n');
      // A previous build's output (marked by .nojekyll) is replaced.
      const site = path.join(root, 'site');
      await buildSite({ bundleDir: bundle, outDir: site, now: NOW });
      await buildSite({ bundleDir: bundle, outDir: site, now: NOW });
      expect(await readFile(path.join(site, 'a.html'), 'utf8')).toContain('<h1');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('the docs/ bundle', () => {
  it('builds with no errors in strict mode', async () => {
    const result = await buildSite({ bundleDir: path.join(REPO, 'docs'), outDir: null, now: NOW, strict: true });
    expect(result.errors).toEqual([]);
    expect(result.concepts.length).toBeGreaterThan(20);
  });
});
