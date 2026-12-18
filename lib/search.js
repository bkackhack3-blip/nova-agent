import { httpGet, htmlToText, clip, UA } from './util.js';

function parseMojeek(html) {
  const out = [];
  const re = /<a class="ob"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<p class="s">([\s\S]*?)<\/p>/g;
  let m;
  while ((m = re.exec(html)) && out.length < 8) {
    out.push({ title: htmlToText(m[2]), url: m[1], snippet: htmlToText(m[3]) });
  }
  return out;
}

function parseDdgLite(html) {
  const out = [];
  const re = /<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td[^>]*class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g;
  let m;
  while ((m = re.exec(html)) && out.length < 8) {
    out.push({ title: htmlToText(m[2]), url: m[1], snippet: htmlToText(m[3]) });
  }
  return out;
}

function decodeBingUrl(u) {
  try {
    const url = new URL(u.replace(/&amp;/g, '&'));
    if (!/bing\.com$/.test(url.hostname) || !url.pathname.startsWith('/ck/a')) return u;
    const b = url.searchParams.get('u') || '';
    const raw = b.startsWith('a1') ? b.slice(2) : b;
    const pad = raw + '='.repeat((4 - (raw.length % 4)) % 4);
    const dec = Buffer.from(pad.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return /^https?:\/\//.test(dec) ? dec : u;
  } catch { return u; }
}

function parseBing(html) {
  const out = [];
  const re = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<p[^>]*>([\s\S]*?)<\/p>)?/g;
  let m;
  while ((m = re.exec(html)) && out.length < 8) {
    out.push({ title: htmlToText(m[2]), url: decodeBingUrl(m[1]), snippet: htmlToText(m[3] || '') });
  }
  return out;
}

async function wikipedia(q) {
  const r = await httpGet(`https://ar.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&srlimit=5`);
  const j = JSON.parse(r.text);
  return (j.query?.search ?? []).map((s) => ({
    title: s.title,
    url: `https://ar.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, '_'))}`,
    snippet: htmlToText(s.snippet || ''),
  }));
}

export async function webSearch(query) {
  const q = encodeURIComponent(query);
  const attempts = [
    { name: 'mojeek', url: `https://www.mojeek.com/search?q=${q}`, parse: parseMojeek },
    { name: 'ddg-lite', url: `https://lite.duckduckgo.com/lite/?q=${q}`, parse: parseDdgLite },
    { name: 'bing', url: `https://www.bing.com/search?q=${q}&setlang=ar`, parse: parseBing },
  ];
  for (const a of attempts) {
    try {
      const r = await httpGet(a.url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, timeout: 8000 });
      if (r.status !== 200) continue;
      const hits = a.parse(r.text);
      if (hits.length) return { engine: a.name, results: hits };
    } catch { /* next */ }
  }
  try {
    const hits = await wikipedia(query);
    if (hits.length) return { engine: 'wikipedia', results: hits };
  } catch { /* ignore */ }
  return { engine: 'none', results: [] };
}

export async function fetchPage(url) {
  const r = await httpGet(url, { timeout: 15000 });
  return { status: r.status, url: r.url, text: clip(htmlToText(r.text), 8000) };
}
