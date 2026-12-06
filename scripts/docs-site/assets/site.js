// Client-side search, mobile navigation and table-of-contents highlighting.
// Every URL is relative to the page (the site is served from a subpath).
(() => {
  const root = document.querySelector('meta[name="okf-root"]')?.content || './';

  // Mobile navigation.
  const toggle = document.querySelector('.nav-toggle');
  toggle?.addEventListener('click', () => {
    const open = document.body.classList.toggle('nav-open');
    toggle.setAttribute('aria-expanded', String(open));
  });

  // Search over search-index.json: every query term must match; the score favors
  // title, then tags and type, then description, then body text.
  const input = document.getElementById('okf-search');
  const list = document.getElementById('okf-search-results');
  if (!input || !list) return;
  let index = null;
  let loading = null;
  let selected = -1;

  const load = () =>
    (loading ??= fetch(`${root}search-index.json`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        index = data.map((d) => ({
          ...d,
          _t: d.t.toLowerCase(),
          _g: `${(d.g || []).join(' ')} ${d.y}`.toLowerCase(),
          _d: (d.d || '').toLowerCase(),
          _x: (d.x || '').toLowerCase(),
        }));
      })
      .catch(() => {
        index = [];
      }));

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };

  function search(q) {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const out = [];
    for (const d of index) {
      let score = 0;
      let all = true;
      for (const t of terms) {
        let s = 0;
        if (d._t.includes(t)) s += d._t.startsWith(t) ? 12 : 8;
        if (d._g.includes(t)) s += 4;
        if (d._d.includes(t)) s += 3;
        if (d._x.includes(t)) s += 1;
        if (!s) {
          all = false;
          break;
        }
        score += s;
      }
      if (all) out.push({ d, score: d.s === 'stable' ? score : score / 4 });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 12).map((r) => r.d);
  }

  function show(results, q) {
    list.replaceChildren();
    selected = -1;
    if (!q.trim()) {
      list.hidden = true;
      return;
    }
    if (!results.length) {
      list.append(el('li', 'empty', 'No matches'));
    }
    for (const d of results) {
      const li = el('li');
      const a = el('a');
      a.href = root + d.u;
      a.append(el('span', 'r-title', d.t), el('span', 'r-meta', d.s === 'stable' ? d.y : `${d.y} · ${d.s}`));
      if (d.d) a.append(el('span', 'r-desc', d.d));
      li.append(a);
      list.append(li);
    }
    list.hidden = false;
  }

  input.addEventListener('focus', load, { once: true });
  input.addEventListener('input', async () => {
    await load();
    show(search(input.value), input.value);
  });
  input.addEventListener('keydown', (e) => {
    const links = [...list.querySelectorAll('a')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!links.length) return;
      e.preventDefault();
      selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
      links.forEach((a, i) => a.classList.toggle('sel', i === selected));
    } else if (e.key === 'Enter') {
      if (list.hidden) return;
      const target = links[selected >= 0 ? selected : 0];
      if (target) window.location.href = target.href;
    } else if (e.key === 'Escape') {
      input.value = '';
      show([], '');
      input.blur();
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search')) list.hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== input && !/input|textarea/i.test(document.activeElement?.tagName || '')) {
      e.preventDefault();
      input.focus();
    }
  });

  // Highlight the current section in the table of contents.
  const tocLinks = [...document.querySelectorAll('.toc a')];
  if (tocLinks.length && 'IntersectionObserver' in window) {
    const byId = new Map(tocLinks.map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
    const obs = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          tocLinks.forEach((a) => a.classList.remove('active'));
          byId.get(en.target.id)?.classList.add('active');
        }
      },
      { rootMargin: '-10% 0px -80% 0px' },
    );
    for (const id of byId.keys()) {
      const h = document.getElementById(id);
      if (h) obs.observe(h);
    }
  }
})();
