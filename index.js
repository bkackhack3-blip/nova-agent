import fs from 'node:fs';
import path from 'node:path';
import {
  makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion,
  downloadMediaMessage, DisconnectReason, Browsers,
} from '@whiskeysockets/baileys';
import Pino from 'pino';
import { Memory } from './lib/memory.js';
import { makeSyncer } from './lib/sync.js';
import { Reminders, Tasks } from './lib/tools.js';
import { runAgent } from './lib/agent.js';
import { extractText } from './lib/office.js';
import { startTelegram, partsFromMessage, sendReply } from './lib/telegram.js';
import { pollDeviceToken, saveToken, whoami } from './lib/github.js';
import { log, ensureDir } from './lib/util.js';

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const WORK_DIR = process.env.WORK_DIR || path.join(process.cwd(), 'work');
const OWNER_NUMBER = String(process.env.OWNER_NUMBER || '').replace(/\D/g, '');
if (!OWNER_NUMBER) { console.error('OWNER_NUMBER secret is required'); process.exit(1); }
const PAIR_NUMBER = String(process.env.PAIR_NUMBER || '').replace(/\D/g, '');
const GROUP_IDS = String(process.env.GROUP_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const MODEL = process.env.MODEL || 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = process.env.FALLBACK_MODEL || 'gemini-3.1-flash-lite';
const OWNER_JID = `${OWNER_NUMBER}@s.whatsapp.net`;

ensureDir(DATA_DIR); ensureDir(WORK_DIR); ensureDir(path.join(WORK_DIR, 'in'));

const logger = Pino({ level: 'silent' });
const memory = new Memory(DATA_DIR);
const reminders = new Reminders(path.join(DATA_DIR, 'reminders.json'));
const tasks = new Tasks(path.join(DATA_DIR, 'tasks.json'));
const syncer = makeSyncer(DATA_DIR, { intervalMs: 120000 });

let sock = null;
let connecting = false;
const seen = new Set();
const startedAt = Date.now();

function jidOfOwner() { return OWNER_JID; }

async function connect() {
  if (connecting) return;
  connecting = true;
  try {
    const { state, saveCreds } = await useMultiFileAuthState(path.join(DATA_DIR, 'auth'));
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
    sock = makeWASocket({
      version,
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: Browsers.macOS('Desktop'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      getMessage: async () => undefined,
    });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', onUpdate(state));
    sock.ev.on('messages.upsert', onMessages);

    log('socket created; registered =', state.creds.registered);
  } finally {
    connecting = false;
  }
}

let lastCodeAt = 0;
async function issuePairingCode(state) {
  try {
    const code = await sock.requestPairingCode(PAIR_NUMBER);
    console.log(`PAIRING_CODE=${code}`);
    log('pairing code issued');
    try {
      ensureDir(path.join(DATA_DIR, 'state'));
      fs.writeFileSync(path.join(DATA_DIR, 'state', 'pairing.txt'), `${code}\n${new Date().toISOString()}\n`);
    } catch (e) { log('pair file error', e.message); }
    await syncer.syncOnce('pairing');
  } catch (e) {
    log('pairing error:', e.message);
    try { fs.writeFileSync(path.join(DATA_DIR, 'state', 'pairing-error.txt'), `${e.message}\n${new Date().toISOString()}\n`); } catch {}
    await syncer.syncOnce('pair-error');
  }
}

function onUpdate(state) {
  return async (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (qr && !state.creds.registered) {
      if (!PAIR_NUMBER) log('QR received but no PAIR_NUMBER set');
      else if (Date.now() - lastCodeAt > 60000) {
        lastCodeAt = Date.now();
        setTimeout(() => { issuePairingCode(state); }, 15000);
      }
    }
    if (connection === 'open') {
      log('CONNECTED to WhatsApp as', sock?.user?.id);
      try { fs.rmSync(path.join(DATA_DIR, 'state', 'pairing.txt'), { force: true }); } catch {}
      await syncer.syncOnce('connected');
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut || code === 401;
      log('connection closed. code =', code, 'loggedOut =', loggedOut);
      await syncer.syncOnce('disconnected');
      if (loggedOut) { log('logged out — stopping'); process.exit(0); }
      setTimeout(() => { sock = null; connect(); }, 5000);
    }
  };
}

function textOf(m) {
  if (!m) return '';
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || m.documentMessage?.caption || '';
}

async function mediaParts(msg) {
  const m = msg.message || {};
  const parts = [];
  const ctx = { logger, reuploadRequest: sock.updateMediaMessage };
  try {
    if (m.imageMessage) {
      const buf = await downloadMediaMessage(msg, 'buffer', {}, ctx);
      const imgFile = path.join(WORK_DIR, 'in', `img-${Date.now()}.jpg`);
      fs.writeFileSync(imgFile, buf);
      parts.lastMedia = imgFile;
      parts.push({ inlineData: { mimeType: m.imageMessage.mimetype || 'image/jpeg', data: buf.toString('base64') } });
    } else if (m.documentMessage) {
      const buf = await downloadMediaMessage(msg, 'buffer', {}, ctx);
      const name = m.documentMessage.fileName || `doc-${Date.now()}`;
      const file = path.join(WORK_DIR, 'in', name.replace(/[/\\]/g, '_'));
      fs.writeFileSync(file, buf);
      parts.lastMedia = file;
      const { kind, text } = await extractText(file, m.documentMessage.mimetype || '');
      parts.push({ text: `[ملف مرفق: ${name} — نوع ${kind}]\n${text || '(بلا نص)'}` });
    } else if (m.audioMessage) {
      const buf = await downloadMediaMessage(msg, 'buffer', {}, ctx);
      parts.push({ inlineData: { mimeType: m.audioMessage.mimetype || 'audio/ogg', data: buf.toString('base64') } });
      parts.push({ text: '[رسالة صوتية من المستعمل — سمعها وجاوب]' });
    } else if (m.videoMessage) {
      parts.push({ text: '[المستعمل صيفط فيديو — ما عنديش صلاحية نشوفو دابا، قول ليه يصيفط تصاور ولا وصف]' });
    } else if (m.stickerMessage) {
      parts.push({ text: '[ستيكر]' });
    }
  } catch (e) {
    log('media error:', e.message);
    parts.push({ text: `[ميديا وصلات ولكن ما قدرتش نحملها: ${e.message}]` });
  }
  return parts;
}

async function onMessages({ messages, type }) {
  if (type !== 'notify') return;
  for (const msg of messages) {
    try { await handleMessage(msg); } catch (e) { log('handle error:', e.stack?.slice(0, 500)); }
  }
}

async function handleMessage(msg) {
  const jid = msg.key?.remoteJid;
  if (!jid) return;
  if (jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return;
  if (seen.has(msg.key.id)) return;
  seen.add(msg.key.id);
  if (seen.size > 500) seen.clear();

  const isGroup = jid.endsWith('@g.us');
  const fromMe = !!msg.key.fromMe;
  const sender = isGroup ? msg.key.participant : jid;
  const isOwner = sender === OWNER_JID || jid === OWNER_JID;

  if (fromMe && jid !== OWNER_JID) return;

  if (isGroup) {
    const mentioned = !!msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.includes(sock.user?.id || '');
    if (!GROUP_IDS.includes(jid) && !mentioned) return;
  }

  const text = textOf(msg.message).trim();
  const parts = [];
  if (text) parts.push({ text });
  const media = await mediaParts(msg);
  parts.push(...media);
  if (!parts.length) return;
  if (!text && !media.length) return;

  log(`message from ${sender} (group=${isGroup}) len=${text.length}`);
  try { await sock.sendPresenceUpdate('composing', jid); } catch {}

  const ctx = { chatId: jid, isOwner, memory, dataDir: DATA_DIR, workDir: WORK_DIR, outbox: [], reminders, tasks, lastMedia: media.lastMedia || null };
  const started = Date.now();
  const { reply, usedModel } = await runAgent({ ctx, userParts: parts, models: ['gemini-3.1-flash-lite', MODEL, FALLBACK_MODEL] });
  log(`answered in ${Date.now() - started}ms with ${usedModel}`);

  const out = [];
  if (reply) out.push({ type: 'text', text: reply });
  out.push(...ctx.outbox);
  if (!out.length) out.push({ type: 'text', text: 'صافي.' });

  for (const item of out) {
    try {
      if (item.type === 'text') await sock.sendMessage(jid, { text: item.text }, { quoted: msg });
      else if (item.type === 'image') await sock.sendMessage(jid, { image: fs.readFileSync(item.path), caption: item.caption || '' });
      else if (item.type === 'audio') await sock.sendMessage(jid, { audio: fs.readFileSync(item.path), mimetype: 'audio/ogg; codecs=opus', ptt: true });
      else if (item.type === 'video') await sock.sendMessage(jid, { video: fs.readFileSync(item.path), caption: item.caption || '' });
      else if (item.type === 'document') {
        const name = path.basename(item.path);
        await sock.sendMessage(jid, { document: fs.readFileSync(item.path), fileName: name, mimetype: mimeOf(name) });
      }
    } catch (e) {
      log('send error:', e.message);
    }
  }
  await syncer.syncOnce('after-message');
}

function mimeOf(name) {
  const ext = path.extname(name).toLowerCase();
  return ({ '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.txt': 'text/plain' })[ext] || 'application/octet-stream';
}

function startLoops() {
  setInterval(async () => {
    const due = reminders.due();
    for (const r of due) {
      const body = `⏰ تذكير: ${r.text}`;
      try {
        if (String(r.chatId).startsWith('tg:')) {
          const tg = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
          if (!tg) continue;
          await sendReply(tg, String(r.chatId).slice(3), body, []);
        } else {
          if (!sock) continue;
          await sock.sendMessage(r.chatId, { text: body });
        }
        reminders.drop(r.id);
      } catch (e) { log('reminder send failed:', e.message); }
    }
  }, 20000);

  setInterval(async () => {
    const active = tasks.active;
    if (!active) return;
    if (!sock && !String(process.env.TELEGRAM_BOT_TOKEN || '').trim()) return;
    if (Date.now() - lastTaskRun < 180000) return;
    lastTaskRun = Date.now();
    const ctx = { chatId: OWNER_JID, isOwner: true, memory, dataDir: DATA_DIR, workDir: WORK_DIR, outbox: [], reminders, tasks };
    const progress = active.progress.map((p) => `- ${p.text}`).join('\n') || '(ما كاين تقدم بعد)';
    const prompt = `[مهمة جارية — كمّل بوحدك بلا ما تسول المستعمل]\nالهدف: ${active.goal}\nالتقدم حتى دابا:\n${progress}\n\nدير الخطوة التالية دابا. إلا كملت كلشي، عيّط finish_task. جاوب بجملة قصيرة على اللي درت.`;
    try {
      const { reply } = await runAgent({ ctx, userParts: [{ text: prompt }], models: ['gemini-3.1-flash-lite', MODEL, FALLBACK_MODEL], maxSteps: 6 });
      tasks.step(reply || 'خطوة');
      if (reply) await sock.sendMessage(OWNER_JID, { text: reply });
      for (const item of ctx.outbox) {
        if (item.type === 'document') await sock.sendMessage(OWNER_JID, { document: fs.readFileSync(item.path), fileName: path.basename(item.path), mimetype: mimeOf(item.path) });
        if (item.type === 'image') await sock.sendMessage(OWNER_JID, { image: fs.readFileSync(item.path) });
      }
      await syncer.syncOnce('task-step');
    } catch (e) { log('task step error:', e.message); }
  }, 60000);

  setInterval(async () => {
    const p = path.join(DATA_DIR, 'state', 'github-pending.json');
    if (!fs.existsSync(p)) return;
    let pend;
    try { pend = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return; }
    if (!pend?.device_code) return;
    if (Date.now() > (pend.expires_at || 0)) { fs.rmSync(p, { force: true }); return; }
    if (Date.now() - (pend.last_poll || 0) < (pend.interval || 5) * 1000) return;
    pend.last_poll = Date.now();
    try { fs.writeFileSync(p, JSON.stringify(pend)); } catch {}
    try {
      const r = await pollDeviceToken(pend.device_code);
      if (r.access_token) {
        let login = null;
        try { login = (await whoami(r.access_token)).login; } catch {}
        saveToken(DATA_DIR, { token: r.access_token, scope: r.scope, token_type: r.token_type, login, ts: new Date().toISOString() });
        fs.rmSync(p, { force: true });
        await syncer.syncOnce('github-linked');
        const msg = `✅ GitHub تربط${login ? ' بحساب ' + login : ''}. دابا نقدر نخدم على الrepos ديالك.`;
        const tg = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
        if (String(pend.chatId).startsWith('tg:') && tg) await sendReply(tg, String(pend.chatId).slice(3), msg, []);
        else if (sock) await sock.sendMessage(pend.chatId, { text: msg });
        log('github linked:', login);
      } else if (r.error && r.error !== 'authorization_pending' && r.error !== 'slow_down') {
        fs.rmSync(p, { force: true });
        log('github device flow ended:', r.error);
      }
    } catch (e) { log('github poll error:', e.message); }
  }, 8000);

  setInterval(() => log('alive', Math.round((Date.now() - startedAt) / 60000) + 'min'), 600000);
}

let lastTaskRun = 0;

process.on('unhandledRejection', (e) => log('unhandledRejection:', e?.message || e));
process.on('uncaughtException', (e) => log('uncaughtException:', e?.message || e));

const TG_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const OWNER_TG_ENV = String(process.env.OWNER_TELEGRAM_ID || '').trim();
const TG_OWNER_FILE = path.join(DATA_DIR, 'telegram-owner.json');

function tgOwnerId() {
  try { return String(JSON.parse(fs.readFileSync(TG_OWNER_FILE, 'utf8')).userId || ''); } catch { return OWNER_TG_ENV; }
}
function setTgOwner(userId) {
  try { fs.writeFileSync(TG_OWNER_FILE, JSON.stringify({ userId: String(userId), ts: new Date().toISOString() })); } catch {}
}

async function startTelegramChannel(token) {
  const onUpdate = async (msg, chatId, userId) => {
    const text = (msg.text || '').trim();
    if (text === '/start') {
      if (!tgOwnerId()) {
        setTgOwner(userId);
        await sendReply(token, chatId, 'مرحبا، أنا لينا، من تطوير Simo Black. تسجلت كالمستعمل ديالي — كتب ليا شنو بغيتي.', []);
        await syncer.syncOnce('tg-owner');
        return;
      }
      await sendReply(token, chatId, 'مرحبا، أنا لينا، من تطوير Simo Black. كيفاش نعاونك؟', []);
      return;
    }
    const owner = tgOwnerId();
    const isOwner = !!owner && String(userId) === String(owner);
    const parts = await partsFromMessage(token, msg, WORK_DIR);
    if (!parts.length) return;
    log(`telegram message from ${userId} chat=${chatId} owner=${isOwner}`);
    const ctx = { chatId: `tg:${chatId}`, isOwner, memory, dataDir: DATA_DIR, workDir: WORK_DIR, outbox: [], reminders, tasks, lastMedia: parts.lastMedia || null };
    const started = Date.now();
    const { reply, usedModel } = await runAgent({ ctx, userParts: parts, models: ['gemini-3.1-flash-lite', MODEL, FALLBACK_MODEL] });
    log(`telegram answered in ${Date.now() - started}ms with ${usedModel}`);
    await sendReply(token, chatId, reply || (ctx.outbox.length ? '' : 'صافي.'), ctx.outbox);
    await syncer.syncOnce('tg-message');
  };
  startTelegram({ token, onUpdate }).catch((e) => log('telegram crashed:', e.message));
}

log('LINA starting. data =', DATA_DIR, 'owner =', OWNER_NUMBER, 'pair =', PAIR_NUMBER || 'none', 'telegram =', TG_TOKEN ? 'on' : 'off');
syncer.start();
startLoops();

let waRegistered = false;
try { waRegistered = !!JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'auth', 'creds.json'), 'utf8')).registered; } catch {}
if (TG_TOKEN) startTelegramChannel(TG_TOKEN);
if (PAIR_NUMBER || waRegistered) connect();
else log('whatsapp: skipped (no paired session, no PAIR_NUMBER)');

// stop a pairing-only run that never connected
if (PAIR_NUMBER) {
  setTimeout(() => {
    if (!sock?.user?.id) { log('pairing window over, exiting'); syncer.syncOnce('pair-timeout').then(() => process.exit(0)); }
  }, 20 * 60000);
}
