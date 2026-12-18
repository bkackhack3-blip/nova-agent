import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ensureDir, clip } from './util.js';

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, ...opts }, (err, stdout) => resolve({ ok: !err, out: stdout || '' }));
  });
}

const TEXTY = /\.(txt|md|csv|json|html|xml|log|js|py|ts|srt)$/i;

export async function extractText(filePath, mime = '') {
  const ext = path.extname(filePath).toLowerCase();
  if (TEXTY.test(filePath)) return { kind: 'text', text: clip(fs.readFileSync(filePath, 'utf8'), 12000) };
  if (ext === '.pdf' || mime.includes('pdf')) {
    const r = await run('pdftotext', ['-layout', filePath, '-']);
    if (r.ok && r.out.trim()) return { kind: 'pdf', text: clip(r.out, 14000) };
    return { kind: 'pdf', text: '(PDF بلا نص قابل للقراءة — يمكن يكون سكان)' };
  }
  if (['.docx', '.pptx', '.xlsx', '.odt', '.ods', '.odp'].includes(ext)) {
    const map = { '.docx': 'word/document.xml', '.pptx': 'ppt/slides/*.xml', '.xlsx': 'xl/sharedStrings.xml', '.odt': 'content.xml', '.ods': 'content.xml', '.odp': 'content.xml' };
    const r = await run('unzip', ['-p', filePath, map[ext]]);
    if (r.ok) {
      const text = r.out
        .replace(/<\/w:p>|<\/a:p>|<\/text:p>/g, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return { kind: ext.slice(1), text: clip(text, 14000) };
    }
    return { kind: ext.slice(1), text: '(ما قدرتش نقرا الملف)' };
  }
  return { kind: 'unknown', text: '' };
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function specToHtml(spec) {
  const title = esc(spec.title || 'وثيقة');
  const blocks = [];
  for (const s of spec.sections || []) {
    if (s.heading) blocks.push(`<h2>${esc(s.heading)}</h2>`);
    if (s.body) blocks.push(`<p>${esc(s.body).replace(/\n/g, '<br>')}</p>`);
    if (Array.isArray(s.bullets) && s.bullets.length) blocks.push(`<ul>${s.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`);
    if (Array.isArray(s.rows) && s.rows.length) {
      blocks.push(`<table>${s.rows.map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`);
    }
  }
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 18mm; }
  body { font-family: 'Amiri','Noto Naskh Arabic','Noto Sans Arabic',serif; font-size: 14pt; line-height: 1.9; color:#111; }
  h1 { font-size: 22pt; text-align:center; margin: 0 0 18px; }
  h2 { font-size: 16pt; margin: 18px 0 8px; border-bottom: 1px solid #ddd; padding-bottom:4px; }
  p { margin: 6px 0; white-space: pre-wrap; }
  table { border-collapse: collapse; width: 100%; margin: 8px 0; }
  td { border: 1px solid #bbb; padding: 6px 8px; }
  ul { padding-inline-start: 22px; }
  </style></head><body><h1>${title}</h1>${blocks.join('\n')}</body></html>`;
}

async function chromePath() {
  const cands = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/google/chrome/chrome'].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch {} }
  return null;
}

async function buildPdf(spec, outPath) {
  const exe = await chromePath();
  if (!exe) throw new Error('ما لقيتش Chrome باش نطبع PDF');
  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({ executablePath: exe, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  try {
    const page = await browser.newPage();
    await page.setContent(specToHtml(spec), { waitUntil: 'networkidle0' });
    await page.pdf({ path: outPath, format: 'A4', printBackground: true, margin: { top: '16mm', bottom: '16mm', left: '16mm', right: '16mm' } });
  } finally {
    await browser.close();
  }
  return outPath;
}

export async function buildFile(kind, spec, outDir) {
  ensureDir(outDir);
  const safe = String(spec.filename || spec.title || 'document').replace(/[^\p{L}\p{N}_\- .]/gu, '').trim().slice(0, 60) || 'document';
  const base = safe.replace(/\.(pdf|docx|pptx|xlsx|txt)$/i, '');
  if (kind === 'pdf') {
    const out = path.join(outDir, `${base}.pdf`);
    return await buildPdf(spec, out);
  }
  if (kind === 'docx') {
    const { Document, Packer, Paragraph, HeadingLevel, TextRun } = await import('docx');
    const children = [new Paragraph({ text: spec.title || '', heading: HeadingLevel.TITLE, bidirectional: true })];
    for (const s of spec.sections || []) {
      if (s.heading) children.push(new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_1, bidirectional: true }));
      if (s.body) for (const line of String(s.body).split('\n')) children.push(new Paragraph({ children: [new TextRun({ text: line })], bidirectional: true }));
      for (const b of s.bullets || []) children.push(new Paragraph({ text: b, bullet: { level: 0 }, bidirectional: true }));
      for (const row of s.rows || []) children.push(new Paragraph({ text: row.join(' | '), bidirectional: true }));
    }
    const doc = new Document({ sections: [{ children }] });
    const buf = await Packer.toBuffer(doc);
    const out = path.join(outDir, `${base}.docx`);
    fs.writeFileSync(out, buf);
    return out;
  }
  if (kind === 'pptx') {
    const PptxGenJS = (await import('pptxgenjs')).default;
    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_16x9';
    pptx.rtlMode = true;
    const t = pptx.addSlide();
    t.addText(spec.title || '', { x: 0.5, y: 2.2, w: 9, h: 1.6, fontSize: 40, bold: true, align: 'center', rtlMode: true });
    for (const s of spec.slides || []) {
      const sl = pptx.addSlide();
      if (s.title) sl.addText(s.title, { x: 0.4, y: 0.3, w: 9.2, h: 0.9, fontSize: 28, bold: true, align: 'right', rtlMode: true });
      const bullets = (s.bullets || []).map((b) => ({ text: b, options: { bullet: true, rtlMode: true, breakLine: true } }));
      if (bullets.length) sl.addText(bullets, { x: 0.5, y: 1.35, w: 9, h: 4.6, fontSize: 18, align: 'right', rtlMode: true });
      if (s.body) sl.addText(s.body, { x: 0.5, y: 1.35, w: 9, h: 4.6, fontSize: 16, align: 'right', rtlMode: true });
    }
    const out = path.join(outDir, `${base}.pptx`);
    await pptx.writeFile({ fileName: out });
    return out;
  }
  if (kind === 'xlsx') {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const sheets = spec.sheets?.length ? spec.sheets : [{ name: 'Sheet1', rows: spec.rows || [] }];
    for (const s of sheets) {
      const ws = wb.addWorksheet(String(s.name || 'Sheet1').slice(0, 28));
      ws.views = [{ rightToLeft: true }];
      for (const row of s.rows || []) ws.addRow(row);
      ws.columns?.forEach?.((c) => { c.width = 22; });
    }
    const out = path.join(outDir, `${base}.xlsx`);
    await wb.xlsx.writeFile(out);
    return out;
  }
  if (kind === 'html') {
    const html = spec.html && String(spec.html).includes('<') ? String(spec.html) : specToHtml(spec);
    const out = path.join(outDir, `${base}.html`);
    fs.writeFileSync(out, html);
    return out;
  }
  const out = path.join(outDir, `${base}.txt`);
  const lines = [spec.title || ''];
  for (const s of spec.sections || []) {
    if (s.heading) lines.push('', s.heading);
    if (s.body) lines.push(s.body);
    for (const b of s.bullets || []) lines.push('- ' + b);
  }
  fs.writeFileSync(out, lines.join('\n'));
  return out;
}

export async function screenshotUrl(url, outDir, { width = 1200, height = 800 } = {}) {
  ensureDir(outDir);
  const exe = await chromePath();
  if (!exe) throw new Error('ما لقيتش Chrome');
  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({ executablePath: exe, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height });
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
    const out = path.join(outDir, `shot-${Date.now()}.png`);
    await page.screenshot({ path: out, fullPage: false });
    return out;
  } finally { await browser.close(); }
}

export async function shortenUrl(url) {
  const r = await fetch(`https://is.gd/create.php?format=simple&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(15000) });
  const t = (await r.text()).trim();
  if (!r.ok || !t.startsWith('http')) throw new Error('ما قدرتش نقصر الرابط');
  return t;
}
