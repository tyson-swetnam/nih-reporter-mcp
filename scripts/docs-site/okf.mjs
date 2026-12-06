// OKF v0.3 bundle reader: discovery (SPEC 3), frontmatter (4.1), trust tiers (5.3),
// lifecycle (5.4, 5.5) and path resolution (6). Consumer rules from SPEC 11.2 apply:
// unknown keys are kept, missing optional families never reject a concept, and
// null / "" / [] are treated as absent.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

export const RESERVED = new Set(['index.md', 'log.md']);
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Recursively list bundle files (POSIX-style relative paths), skipping dot-files (SPEC 3). */
export async function listFiles(root, rel = '') {
  const out = [];
  const entries = await readdir(path.join(root, rel), { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(root, r)));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/** Split a Markdown file into { frontmatter, body, error }. YAML 1.2 core schema, unique keys. */
export function splitFrontmatter(text) {
  const src = text.replace(/^\uFEFF/, '');
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { frontmatter: null, body: src, error: null };
  try {
    const data = parseYaml(m[1] ?? '', { schema: 'core', uniqueKeys: true, version: '1.2' });
    if (data !== null && (typeof data !== 'object' || Array.isArray(data))) {
      return { frontmatter: null, body: src.slice(m[0].length), error: 'frontmatter is not a mapping' };
    }
    return { frontmatter: data ?? {}, body: src.slice(m[0].length), error: null };
  } catch (err) {
    return { frontmatter: null, body: src.slice(m[0].length), error: `invalid YAML frontmatter: ${err.message}` };
  }
}

/** SPEC 11.2 rule 1: null, "" and [] are the same as absent. */
export function present(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string' && v.trim() === '') return false;
  if (Array.isArray(v) && v.length === 0) return false;
  return true;
}

/** SPEC 11.2 rule 2: one item counts as a list with one item; never split scalars at commas. */
export function asList(v) {
  if (!present(v)) return [];
  return Array.isArray(v) ? v.filter(present) : [v];
}

const FULL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

/**
 * Parse an OKF timestamp: an RFC 3339 date-time with an offset, or a full-date (midnight UTC).
 * No other form is valid (SPEC 5), so anything else returns null.
 */
export function parseTimestamp(v) {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const fd = FULL_DATE.exec(s);
  let d = null;
  if (fd) {
    d = new Date(Date.UTC(Number(fd[1]), Number(fd[2]) - 1, Number(fd[3])));
    if (d.getUTCMonth() !== Number(fd[2]) - 1 || d.getUTCDate() !== Number(fd[3])) return null;
  } else if (DATE_TIME.test(s)) {
    d = new Date(s.replace(' ', 'T'));
  }
  return d && !Number.isNaN(d.getTime()) ? d : null;
}
const toDate = parseTimestamp;

/** generated, or null when it is absent or lacks its REQUIRED `by` (SPEC 5.2, 11.2 rule 3). */
export function generatedOf(fm) {
  const g = fm?.generated;
  return g && typeof g === 'object' && !Array.isArray(g) && present(g.by) ? g : null;
}

/** Trust tier from current verification events only (SPEC 5.3). */
export function trustTier(fm) {
  const gen = generatedOf(fm);
  const hasGenerated = !!gen;
  const generatedAt = gen ? toDate(gen.at) : null;
  const events = asList(fm?.verified).filter(
    (e) => e && typeof e === 'object' && present(e.by) && present(e.at),
  );
  const current = [];
  const history = [];
  for (const e of events) {
    const at = toDate(e.at);
    // An event is current when at >= generated.at, or when generated is absent.
    // An event with an unparseable time can't be shown to be current.
    const isCurrent = !hasGenerated || (at && generatedAt && at.getTime() >= generatedAt.getTime());
    (isCurrent ? current : history).push({ by: String(e.by), at: String(e.at) });
  }
  let tier = 'unverified';
  if (current.length) tier = current.some((e) => e.by.startsWith('human:')) ? 'human-reviewed' : 'machine-confirmed';
  return { tier, current, history };
}

/** Freshness from stale_after only (SPEC 5.5). Unparseable values are never fresh. */
export function freshness(fm, now) {
  const v = fm?.stale_after;
  if (!present(v)) return { state: 'none' };
  const d = toDate(v);
  if (!d) return { state: 'malformed', value: String(v) };
  return { state: now.getTime() >= d.getTime() ? 'stale' : 'fresh', value: d.toISOString() };
}

/** status defaults to stable; unknown values are kept but are not stable (SPEC 5.4). */
export function lifecycle(fm) {
  const status = present(fm?.status) ? String(fm.status) : 'stable';
  const known = ['draft', 'stable', 'deprecated'].includes(status);
  return { status, known, current: status === 'stable' };
}

/**
 * Resolve a link target or path field (SPEC 6). Returns
 *   { kind: 'external', url } for a value with a URI scheme,
 *   { kind: 'internal', path, fragment } for an in-bundle path (POSIX, no leading slash),
 *   { kind: 'outside', value } for a path that escapes the bundle root,
 *   { kind: 'fragment', fragment } for a bare "#anchor".
 */
export function resolveRef(value, fromFile) {
  const v = String(value).trim();
  if (SCHEME.test(v) || v.startsWith('//')) return { kind: 'external', url: v };
  if (v === '') return { kind: 'fragment', fragment: '' };
  if (v.startsWith('#')) return { kind: 'fragment', fragment: safeDecode(v.slice(1)) };
  const hash = v.indexOf('#');
  const rawPath = hash >= 0 ? v.slice(0, hash) : v;
  const fragment = hash >= 0 ? safeDecode(v.slice(hash + 1)) : '';
  const q = rawPath.indexOf('?');
  const p = safeDecode(q >= 0 ? rawPath.slice(0, q) : rawPath);
  const base = p.startsWith('/') ? '' : path.posix.dirname(fromFile);
  // Normalize without a leading "/" so ".." past the root stays visible.
  const joined = path.posix.normalize(path.posix.join(base === '.' ? '' : base, p.replace(/^\/+/, '')) || '.');
  if (joined === '..' || joined.startsWith('../')) return { kind: 'outside', value: v };
  let resolved = joined === '.' || joined === './' ? '' : joined.replace(/^\.\//, '');
  if (p.endsWith('/') && resolved && !resolved.endsWith('/')) resolved += '/';
  return { kind: 'internal', path: resolved, fragment };
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Is a sources[].resource a followable value or a scope descriptor (SPEC 5.1)? */
export function isScopeDescriptor(value) {
  // A URI or path can't contain raw whitespace, so any value with whitespace is a descriptor.
  return /\s/.test(String(value).trim());
}

/**
 * Load a bundle. Returns { root, meta, files, concepts, indexes, logs, others, assets, problems }.
 * problems: [{ level: 'error'|'warning', file, message }]
 */
export async function loadBundle(root) {
  const files = await listFiles(root);
  const problems = [];
  const concepts = new Map();
  const indexes = new Map();
  const logs = new Map();
  const others = new Map();
  const assets = [];
  let meta = {};

  for (const rel of files) {
    if (!rel.endsWith('.md')) {
      assets.push(rel);
      continue;
    }
    const text = await readFile(path.join(root, rel), 'utf8');
    const base = path.posix.basename(rel);
    const { frontmatter, body, error } = splitFrontmatter(text);
    if (error) problems.push({ level: 'error', file: rel, message: error });
    const doc = { path: rel, frontmatter: frontmatter ?? {}, body, raw: text };

    if (RESERVED.has(base)) {
      if (base === 'index.md') {
        if (rel === 'index.md') meta = frontmatter ?? {};
        indexes.set(rel, doc);
      } else {
        logs.set(rel, doc);
      }
      continue;
    }
    const type = doc.frontmatter.type;
    if (typeof type === 'string' && type.trim()) {
      const fm = doc.frontmatter;
      concepts.set(rel, {
        ...doc,
        id: rel.replace(/\.md$/, ''),
        type: type.trim(),
        title: present(fm.title) ? String(fm.title) : path.posix.basename(rel, '.md'),
        description: present(fm.description) ? String(fm.description) : '',
        tags: asList(fm.tags).map(String),
        sources: asList(fm.sources).filter((s) => {
          const ok = s && typeof s === 'object' && present(s.resource);
          if (!ok) problems.push({ level: 'warning', file: rel, message: 'sources entry without resource is ignored' });
          return ok;
        }),
        lifecycle: lifecycle(fm),
        trust: trustTier(fm),
      });
      if (present(fm.generated) && !generatedOf(fm)) {
        problems.push({ level: 'warning', file: rel, message: 'generated without by is ignored (OKF 5.2)' });
      }
      for (const e of asList(fm.verified)) {
        if (!e || typeof e !== 'object' || !present(e.by) || !present(e.at)) {
          problems.push({ level: 'warning', file: rel, message: 'verified event without by and at is ignored (OKF 5.2)' });
        }
      }
      if (present(fm.stale_after) && !toDate(fm.stale_after)) {
        problems.push({ level: 'warning', file: rel, message: `stale_after '${fm.stale_after}' is not a valid timestamp, so it is never fresh (OKF 5.5)` });
      }
    } else {
      others.set(rel, doc);
    }
  }
  return { root, meta, files, concepts, indexes, logs, others, assets, problems };
}
