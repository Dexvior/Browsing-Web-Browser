'use strict';
/*
 * What the ad blocker stopped: where each blocked request came from, which page it was on, and what kind it was.
 * Kept small on purpose: the last few hundred blocks plus counters for the busiest sources, so it never grows.
 */
function createAdLog({ maxRecent = 300, maxHosts = 200, now = () => Date.now() } = {}) {
  let recent = [];                       // newest last: { t, host, page, type }
  let hosts = new Map();                 // ad source -> { count, last, types: Set, pages: Map(page -> count) }
  let total = 0, since = now();

  const clip = (v, n, d) => String(v || d).slice(0, n);

  function add(host, page, type) {
    host = clip(host, 100, 'unknown'); page = clip(page, 100, ''); type = clip(type, 24, 'other');
    const t = now();
    total++;
    let h = hosts.get(host);
    if (!h) {
      if (hosts.size >= maxHosts) {                       // make room: forget the source that was seen longest ago
        let oldest = null, oldestT = Infinity;
        for (const [k, v] of hosts) if (v.last < oldestT) { oldestT = v.last; oldest = k; }
        hosts.delete(oldest);
      }
      h = { count: 0, last: t, types: new Set(), pages: new Map() };
      hosts.set(host, h);
    }
    h.count++; h.last = t; h.types.add(type);
    if (page && (h.pages.has(page) || h.pages.size < 20)) h.pages.set(page, (h.pages.get(page) || 0) + 1);
    recent.push({ t, host, page, type });
    if (recent.length > maxRecent) recent.shift();
  }

  function snapshot() {
    const top = [...hosts]
      .sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last)
      .slice(0, 30)
      .map(([host, h]) => ({
        host, count: h.count, last: h.last, types: [...h.types].slice(0, 4),
        pages: [...h.pages].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([page, count]) => ({ page, count })),
      }));
    return { total, since, top, recent: recent.slice(-100).reverse() };
  }

  function clear() { recent = []; hosts = new Map(); total = 0; since = now(); }

  return { add, snapshot, clear };
}

module.exports = { createAdLog };
