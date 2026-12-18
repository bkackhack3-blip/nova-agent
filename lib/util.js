import fs from 'node:fs';
import path from 'node:path';

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export async function httpGet(url, { timeout = 20000, headers = {} } = {}) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ar,fr,en', ...headers },
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  });
  const text = await r.text();
  return { status: r.status, text, url: r.url };
}

export function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function clip(s, n = 6000) {
  if (!s) return '';
  s = String(s);
  return s.length > n ? s.slice(0, n) + '\n[...]' : s;
}

export function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

export function tmpFile(dir, name) {
  ensureDir(dir);
  return path.join(dir, name);
}

export function nowISO() { return new Date().toISOString(); }

export function log(...a) {
  console.log(new Date().toISOString(), ...a);
}
