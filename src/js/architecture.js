import { esc } from './core.js';

const $ = (id) => document.getElementById(id);
const ms = (v) => (v == null || Number.isNaN(v) ? '–' : `${Math.round(v)} ms`);
const kv = (el, pairs) => { el.innerHTML = pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join(''); };

function navTiming() {
  const n = performance.getEntriesByType('navigation')[0];
  if (!n) return kv($('nav-timing'), [['Status', 'Navigation Timing API not available']]);
  const tls = n.secureConnectionStart > 0 ? n.connectEnd - n.secureConnectionStart : 0;
  kv($('nav-timing'), [
    ['Protocol', esc(n.nextHopProtocol || 'unknown')],
    ['DNS lookup', ms(n.domainLookupEnd - n.domainLookupStart)],
    ['TCP connect', ms(n.connectEnd - n.connectStart - tls)],
    ['TLS handshake', tls ? ms(tls) : '0 ms (reused or plain HTTP)'],
    ['Time to first byte', ms(n.responseStart - n.requestStart)],
    ['HTML transfer size', n.transferSize ? `${(n.transferSize / 1024).toFixed(1)} KB (decoded ${(n.decodedBodySize / 1024).toFixed(1)} KB)` : 'served from cache'],
  ]);
}

async function timed(url, opts = {}) {
  const t0 = performance.now();
  const res = await fetch(url, { cache: 'no-store', ...opts });
  await res.arrayBuffer();
  return { res, dur: performance.now() - t0 };
}

async function rtt() {
  const el = $('rtt');
  kv(el, [['Status', 'Pinging…']]);
  const samples = [];
  for (let i = 0; i < 5; i++) samples.push((await timed('/api/health')).dur);
  const sorted = [...samples].sort((a, b) => a - b);
  kv(el, [
    ['Min', ms(sorted[0])],
    ['Median', ms(sorted[2])],
    ['Max', ms(sorted[4])],
    ['Jitter (max − min)', ms(sorted[4] - sorted[0])],
    ['Samples', samples.map((s) => Math.round(s)).join(', ') + ' ms'],
  ]);
}

async function cacheTest() {
  const el = $('cache');
  kv(el, [['Status', 'Testing…']]);
  const row = async (label) => {
    const { res, dur } = await timed('/api/fpl/event-status');
    return [label, `${esc(res.headers.get('x-cache') || 'n/a')} · ${ms(dur)} · <span class="muted small">${esc(res.headers.get('server-timing') || '')}</span>`];
  };
  const a = await row('Request 1');
  const b = await row('Request 2');
  kv(el, [a, b, ['Note', '<span class="muted small">Request 1 may already be a HIT if someone else just warmed the cache.</span>']]);
}

async function healthTest() {
  const el = $('health');
  kv(el, [['Status', 'Probing…']]);
  try {
    const h = await (await fetch('/api/health?probe=1', { cache: 'no-store' })).json();
    kv(el, [
      ['Instance', esc(h.region)],
      ['Runtime', esc(h.runtime)],
      ['Uptime', `${h.uptimeSec}s`],
      ['Cache entries', h.cache.entries],
      ['Hits / misses', `${h.cache.hits} / ${h.cache.misses}`],
      ['Hit ratio', h.cache.hits + h.cache.misses ? `${((100 * h.cache.hits) / (h.cache.hits + h.cache.misses)).toFixed(0)}%` : '–'],
      ['API → FPL latency', h.probe ? (h.probe.ok ? ms(h.probe.ms) : `<span class="pill down">${esc(h.probe.error)}</span>`) : '–'],
    ]);
  } catch (e) {
    kv(el, [['Error', esc(e.message)]]);
  }
}

async function headerTest() {
  const el = $('headers');
  const res = await fetch('/', { method: 'HEAD', cache: 'no-store' });
  const names = ['strict-transport-security', 'content-security-policy', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'x-frame-options', 'content-encoding', 'cache-control'];
  kv(el, names.map((n) => {
    const v = res.headers.get(n);
    return [n, v ? `<code>${esc(v.length > 160 ? `${v.slice(0, 160)}…` : v)}</code>` : '<span class="muted">not set (local dev server, or stripped by the browser)</span>'];
  }));
}

addEventListener('load', () => setTimeout(navTiming, 0));
$('run').addEventListener('click', async () => {
  $('run').disabled = true;
  try {
    await Promise.all([rtt().then(cacheTest), healthTest(), headerTest()]);
  } finally {
    $('run').disabled = false;
  }
});
