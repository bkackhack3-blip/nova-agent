import fs from 'node:fs';
import path from 'node:path';
import { webSearch, fetchPage } from './search.js';
import { buildFile, screenshotUrl, shortenUrl } from './office.js';
import { startDeviceFlow, loadToken, listRepos, createRepo, putFile } from './github.js';
import { generateImage, tts, makeVideo, makeSticker, toAudio, resizeImage, probeMedia } from './media.js';
import { clip, ensureDir, nowISO } from './util.js';

import { execFileSync } from 'node:child_process';

const TZ = 'Africa/Casablanca';
const offCache = new Map();
function offsetMinutesAt(epochMs) {
  const key = Math.floor(epochMs / 3600000);
  if (offCache.has(key)) return offCache.get(key);
  let off = 60;
  try {
    const out = execFileSync('date', ['-d', `@${Math.floor(epochMs / 1000)}`, '+%z'], {
      env: { ...process.env, TZ }, encoding: 'utf8',
    }).trim();
    const m = /^([+-])(\d{2})(\d{2})$/.exec(out);
    if (m) off = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  } catch { /* keep default */ }
  offCache.set(key, off);
  return off;
}

export function localNow() {
  const now = Date.now();
  const d = new Date(now + offsetMinutesAt(now) * 60000);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(),
    h: d.getUTCHours(), mi: d.getUTCMinutes(),
    weekday: d.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }),
  };
}

export function fmtLocal(date) {
  const t = new Date(date).getTime();
  const d = new Date(t + offsetMinutesAt(t) * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function localToUtc(y, mo, d, h, mi) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, 0);
  const off = offsetMinutesAt(guess);
  const off2 = offsetMinutesAt(guess - off * 60000);
  return new Date(guess - off2 * 60000);
}

export function parseWhen(when) {
  const s = String(when || '').trim();
  let m;
  if ((m = /^\+(\d+)\s*(m|min|minute|دقيقة|دقايق)$/i.exec(s))) return new Date(Date.now() + Number(m[1]) * 60000);
  if ((m = /^\+(\d+)\s*(h|hour|ساعة|سوايع|ساعات)$/i.exec(s))) return new Date(Date.now() + Number(m[1]) * 3600000);
  if ((m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(s))) return localToUtc(+m[1], +m[2], +m[3], +m[4], +m[5]);
  const hm = /(\d{1,2}):(\d{2})/.exec(s);
  const now = localNow();
  const tomorrow = /غدا|غداً|tomorrow|demain/i.test(s);
  if (hm) {
    let day = now.d, month = now.mo, year = now.y;
    const target = localToUtc(year, month, day, +hm[1], +hm[2]);
    if (tomorrow || target.getTime() <= Date.now()) {
      const next = new Date(Date.UTC(year, month - 1, day + (tomorrow ? 1 : 1)));
      day = next.getUTCDate(); month = next.getUTCMonth() + 1; year = next.getUTCFullYear();
      return localToUtc(year, month, day, +hm[1], +hm[2]);
    }
    return target;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

export function toolDefs() {
  const S = (description) => ({ type: 'STRING', description });
  return [
    { name: 'web_search', description: 'بحث فأنترنت على معلومات حديثة. استعملو ملي تحتاج شي حاجة ما عندكش عليها يقين.', parameters: { type: 'OBJECT', properties: { query: S('كلمات البحث') }, required: ['query'] } },
    { name: 'fetch_url', description: 'قراءة محتوى صفحة ويب (نص).', parameters: { type: 'OBJECT', properties: { url: S('الرابط الكامل https://...') }, required: ['url'] } },
    { name: 'remember', description: 'تسجيل معلومة دائمة على المستخدم (عادة، مشروع، تفضيل، معلومة مهمة).', parameters: { type: 'OBJECT', properties: { fact: S('المعلومة بصياغة واضحة ومختصرة') }, required: ['fact'] } },
    { name: 'generate_image', description: 'توليد تصويرة من وصف نصي.', parameters: { type: 'OBJECT', properties: { prompt: S('وصف مفصل بالانجليزية عادةً') }, required: ['prompt'] } },
    { name: 'speak', description: 'تحويل نص لرسالة صوتية (voice note).', parameters: { type: 'OBJECT', properties: { text: S('النص'), voice: S('Kore أو Puck أو Aoede اختياري') }, required: ['text'] } },
    {
      name: 'make_file',
      description: 'بناء ملف وتسليمو فواتساب: pdf / docx / pptx / xlsx / txt.',
      parameters: {
        type: 'OBJECT',
        properties: {
          kind: { type: 'STRING', description: 'pdf | docx | pptx | xlsx | txt | html' },
          html: S('كود HTML كامل (للـkind=html)'),
          filename: S('اسم الملف بلا الامتداد'),
          title: S('العنوان'),
          sections: { type: 'ARRAY', description: 'للـpdf/docx/txt: أقسام', items: { type: 'OBJECT', properties: { heading: S('عنوان القسم'), body: S('النص'), bullets: { type: 'ARRAY', items: { type: 'STRING' } }, rows: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } } } } } },
          slides: { type: 'ARRAY', description: 'للـpptx: الشرائح', items: { type: 'OBJECT', properties: { title: S('عنوان الشريحة'), bullets: { type: 'ARRAY', items: { type: 'STRING' } }, body: S('نص') } } },
          sheets: { type: 'ARRAY', description: 'للـxlsx: الجداول', items: { type: 'OBJECT', properties: { name: S('اسم الورقة'), rows: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } } } } } },
        },
        required: ['kind', 'title'],
      },
    },
    { name: 'remind', description: 'تذكير فمستقبل: يبعث رسالة فواتساب فالوقت المحدد.', parameters: { type: 'OBJECT', properties: { when: S('الوقت: "HH:MM" أو "+2h" أو "2026-12-19T09:00"'), text: S('شنو نذكرو') }, required: ['when', 'text'] } },
    { name: 'list_reminders', description: 'لائحة التذكيرات المسجلة.', parameters: { type: 'OBJECT', properties: {} } },
    { name: 'cancel_reminder', description: 'حذف تذكير.', parameters: { type: 'OBJECT', properties: { id: S('رقم التذكير') }, required: ['id'] } },
    { name: 'connect_github', description: 'ربط حساب GitHub: كتولد رابط وكود، المستعمل كيوافق، ومن بعد كتولي عندك صلاحية على الrepos.', parameters: { type: 'OBJECT', properties: {} } },
    { name: 'github_status', description: 'واش GitHub مربوط، وبأشمن حساب.', parameters: { type: 'OBJECT', properties: {} } },
    { name: 'github_list_repos', description: 'لائحة الrepos ديال المستعمل.', parameters: { type: 'OBJECT', properties: { limit: { type: 'NUMBER' } } } },
    { name: 'github_create_repo', description: 'إنشاء repo جديد.', parameters: { type: 'OBJECT', properties: { name: S('اسم الrepo'), private: { type: 'BOOLEAN' }, description: S('وصف') }, required: ['name'] } },
    { name: 'github_save_file', description: 'حفظ/تحديث ملف فـrepo (commit).', parameters: { type: 'OBJECT', properties: { owner: S('المالك'), repo: S('الrepo'), path: S('مسار الملف'), content: S('محتوى الملف نص'), message: S('رسالة commit') }, required: ['owner', 'repo', 'path', 'content'] } },
    { name: 'make_sticker', description: 'ستيكر من تصويرة ولا فيديو (الافتراضي: آخر ملف صيفطو المستعمل).', parameters: { type: 'OBJECT', properties: { path: S('مسار الملف (اختياري)') } } },
    { name: 'to_audio', description: 'تحويل فيديو/صوت لملف صوت (mp3 أو ogg voice note).', parameters: { type: 'OBJECT', properties: { path: S('مسار الملف (اختياري)'), format: S('mp3 أو ogg') } } },
    { name: 'screenshot', description: 'سكرين شوت ديال صفحة ويب من الرابط.', parameters: { type: 'OBJECT', properties: { url: S('الرابط') }, required: ['url'] } },
    { name: 'resize_image', description: 'تبديل حجم تصويرة.', parameters: { type: 'OBJECT', properties: { path: S('اختياري'), width: { type: 'NUMBER' }, height: { type: 'NUMBER' } } } },
    { name: 'media_info', description: 'معلومات على ملف ميديا (مدة، حجم، أبعاد).', parameters: { type: 'OBJECT', properties: { path: S('اختياري') } } },
    { name: 'shorten_url', description: 'تقصير رابط طويل.', parameters: { type: 'OBJECT', properties: { url: S('الرابط') }, required: ['url'] } },
    { name: 'make_video', description: 'فيديو بسيط: تصاور (مولدة من وصف) + صوت narration.', parameters: { type: 'OBJECT', properties: { narration: S('النص اللي كيتقرا'), image_prompts: { type: 'ARRAY', items: { type: 'STRING' }, description: 'وصف كل تصويرة' }, seconds_per_image: { type: 'NUMBER' } }, required: ['narration'] } },
    { name: 'add_task', description: 'تسجيل مهمة طويلة باش تكمّل بوحدك فاش يوقف النقاش.', parameters: { type: 'OBJECT', properties: { goal: S('الهدف') }, required: ['goal'] } },
    { name: 'finish_task', description: 'تسجيل أن المهمة الجارية كملت.', parameters: { type: 'OBJECT', properties: { summary: S('شنو تدار') }, required: ['summary'] } },
  ];
}

export async function runTool(name, args, ctx) {
  const work = path.join(ctx.workDir, 'out');
  ensureDir(work);
  switch (name) {
    case 'web_search': {
      const r = await webSearch(args.query || '');
      if (!r.results.length) return 'ما لقيتش نتائج فالأنترنت دابا.';
      return `محرك: ${r.engine}\n` + r.results.map((x, i) => `${i + 1}. ${x.title}\n${x.url}\n${clip(x.snippet, 300)}`).join('\n\n');
    }
    case 'fetch_url': {
      const r = await fetchPage(args.url);
      return `HTTP ${r.status}\n${clip(r.text, 7000)}`;
    }
    case 'remember': {
      if (!ctx.isOwner) return 'غير مسموح.';
      const res = ctx.memory.addFact(args.fact, 'agent');
      return `تسجل: ${res}`;
    }
    case 'generate_image': {
      const { file, model } = await generateImage(args.prompt || '', work);
      ctx.outbox.push({ type: 'image', path: file });
      return `تصويرة تولدات (${model}) وغادي تتسيفط.`;
    }
    case 'speak': {
      const { file, seconds } = await tts(args.text || '', work, { voice: args.voice || 'Kore' });
      ctx.outbox.push({ type: 'audio', path: file });
      return `رسالة صوتية جاهزة (${seconds}s).`;
    }
    case 'make_file': {
      const file = await buildFile(String(args.kind || 'pdf').toLowerCase(), args, work);
      const size = fs.statSync(file).size;
      ctx.outbox.push({ type: 'document', path: file });
      return `الملف جاهز: ${path.basename(file)} (${Math.round(size / 1024)} KB)`;
    }
    case 'remind': {
      const when = parseWhen(args.when);
      if (!when) return 'ما فهمتش الوقت. عطيني مثلا "18:30" ولا "+2h".';
      const id = ctx.reminders.add({ chatId: ctx.chatId, text: args.text, due: when.toISOString() });
      return `تذكير رقم ${id} مسجل لـ ${fmtLocal(when)} (توقيت المغرب)`;
    }
    case 'list_reminders': {
      const list = ctx.reminders.list(ctx.isOwner ? null : ctx.chatId);
      if (!list.length) return 'ما كاين حتى تذكير.';
      return list.map((r) => `${r.id}. ${r.text} — ${fmtLocal(r.due)}`).join('\n');
    }
    case 'cancel_reminder': {
      const ok = ctx.reminders.remove(args.id);
      return ok ? 'تحيد.' : 'ما لقيتش هاد الرقم.';
    }
    case 'connect_github': {
      const d = await startDeviceFlow();
      const pend = { device_code: d.device_code, user_code: d.user_code, interval: d.interval || 5, expires_at: Date.now() + (d.expires_in || 900) * 1000, chatId: ctx.chatId };
      try {
        ensureDir(path.join(ctx.dataDir, 'state'));
        fs.writeFileSync(path.join(ctx.dataDir, 'state', 'github-pending.json'), JSON.stringify(pend));
      } catch {}
      return `باش تربط GitHub:\n1) حل ${d.verification_uri}\n2) دخل الكود: ${d.user_code}\n3) وافق. الكود صالح 15 دقيقة، وأنا كنعاود التحقق بوحدي.`;
    }
    case 'github_status': {
      const t = loadToken(ctx.dataDir);
      if (!t?.token) return 'GitHub مازال ماشي مربوط. عيط connect_github.';
      return `GitHub مربوط بحساب ${t.login || '?'} (scopes: ${t.scope || '?'})`;
    }
    case 'github_list_repos': {
      const t = loadToken(ctx.dataDir);
      if (!t?.token) return 'GitHub مازال ماشي مربوط. عيط connect_github.';
      const repos = await listRepos(t.token, Number(args.limit) || 20);
      return repos.map((r) => `${r.full_name}${r.private ? ' (خاص)' : ''}`).join('\n');
    }
    case 'github_create_repo': {
      const t = loadToken(ctx.dataDir);
      if (!t?.token) return 'GitHub مازال ماشي مربوط. عيط connect_github.';
      const r = await createRepo(t.token, args.name, args.private !== false, args.description || '');
      return `تصاوب: ${r.full_name} (${r.private ? 'خاص' : 'عمومي'})`;
    }
    case 'github_save_file': {
      const t = loadToken(ctx.dataDir);
      if (!t?.token) return 'GitHub مازال ماشي مربوط. عيط connect_github.';
      const b64 = Buffer.from(String(args.content), 'utf8').toString('base64');
      await putFile(t.token, args.owner, args.repo, args.path, b64, args.message);
      return `تحفظ: ${args.owner}/${args.repo}/${args.path}`;
    }
    case 'make_sticker': {
      const src = args.path || ctx.lastMedia;
      if (!src) return 'ما كاين حتى ملف. صيفط تصويرة ولا فيديو.';
      const f = await makeSticker(src, work);
      ctx.outbox.push({ type: 'sticker', path: f });
      return 'الستيكر واجد.';
    }
    case 'to_audio': {
      const src = args.path || ctx.lastMedia;
      if (!src) return 'ما كاين حتى ملف.';
      const f = await toAudio(src, work, (args.format || 'mp3').toLowerCase() === 'ogg' ? 'ogg' : 'mp3');
      ctx.outbox.push({ type: f.endsWith('.ogg') ? 'audio' : 'document', path: f });
      return 'الصوت واجد: ' + path.basename(f);
    }
    case 'screenshot': {
      const f = await screenshotUrl(args.url, work);
      ctx.outbox.push({ type: 'image', path: f });
      return 'السكرين شوت واجد.';
    }
    case 'resize_image': {
      const src = args.path || ctx.lastMedia;
      if (!src) return 'ما كاين حتى تصويرة.';
      const f = await resizeImage(src, work, Number(args.width) || 800, Number(args.height) || 0);
      ctx.outbox.push({ type: 'image', path: f });
      return 'التصويرة تبدل حجمها.';
    }
    case 'media_info': {
      const src = args.path || ctx.lastMedia;
      if (!src) return 'ما كاين حتى ملف.';
      return JSON.stringify(await probeMedia(src));
    }
    case 'shorten_url': {
      return await shortenUrl(args.url);
    }
    case 'make_video': {
      const prompts = (args.image_prompts || []).slice(0, 8);
      if (!prompts.length) return 'خاصني على الأقل وصف تصويرة وحدة.';
      const images = [];
      for (const p of prompts) {
        try { const g = await generateImage(p, work); images.push(g.file); } catch (e) { return `توليد التصاور وقف: ${e.message}`; }
      }
      let audio = null;
      try { audio = (await tts(args.narration, work)).file; } catch {}
      const vid = await makeVideo({ images, audio, outDir: work, secondsPerImage: Number(args.seconds_per_image) || 4 });
      ctx.outbox.push({ type: 'video', path: vid });
      return `الفيديو جاهز: ${path.basename(vid)}`;
    }
    case 'add_task': {
      ctx.tasks.add(args.goal);
      return 'تسجلت المهمة، غادي نكملها بوحدي.';
    }
    case 'finish_task': {
      ctx.tasks.finish(args.summary);
      return 'صافي، سديت المهمة.';
    }
    default:
      return `أداة غير معروفة: ${name}`;
  }
}

export class Reminders {
  constructor(file) { this.file = file; this.items = readJSON(file, []); }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2)); }
  add(r) { const id = (this.items.at(-1)?.id ?? 0) + 1; this.items.push({ id, ...r, due: r.due }); this.save(); return id; }
  list(chatId) { return this.items.filter((r) => !chatId || r.chatId === chatId); }
  remove(id) { const i = this.items.findIndex((r) => String(r.id) === String(id)); if (i < 0) return false; this.items.splice(i, 1); this.save(); return true; }
  due() { const now = Date.now(); return this.items.filter((r) => new Date(r.due).getTime() <= now); }
  drop(id) { this.remove(id); }
}

export class Tasks {
  constructor(file) { this.file = file; this.data = readJSON(file, { active: null, log: [] }); }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); }
  add(goal) { this.data.active = { goal, progress: [], started: nowISO() }; this.save(); }
  get active() { return this.data.active; }
  step(text) { if (!this.data.active) return; this.data.active.progress.push({ ts: nowISO(), text: String(text).slice(0, 800) }); if (this.data.active.progress.length > 20) this.data.active.progress = this.data.active.progress.slice(-20); this.save(); }
  finish(summary) { if (this.data.active) { this.data.log.push({ ...this.data.active, summary, finished: nowISO() }); if (this.data.log.length > 50) this.data.log = this.data.log.slice(-50); } this.data.active = null; this.save(); }
}

function readJSON(p, def) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; } }
