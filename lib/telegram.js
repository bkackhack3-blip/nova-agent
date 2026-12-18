import fs from 'node:fs';
import path from 'node:path';
import { log, ensureDir } from './util.js';
import { extractText } from './office.js';

const API = (token, method) => `https://api.telegram.org/bot${token}/${method}`;

async function call(token, method, payload, timeoutMs = 70000) {
  const r = await fetch(API(token, method), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description || r.status}`);
  return j.result;
}

async function sendMultipart(token, method, fields, fileField, filePath) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  form.append(fileField, new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  const r = await fetch(API(token, method), { method: 'POST', body: form, signal: AbortSignal.timeout(120000) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description || r.status}`);
  return j.result;
}

export async function downloadFile(token, fileId, outDir) {
  const info = await call(token, 'getFile', { file_id: fileId });
  const r = await fetch(`https://api.telegram.org/file/bot${token}/${info.file_path}`, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`download failed ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  ensureDir(outDir);
  const file = path.join(outDir, `${Date.now()}-${path.basename(info.file_path)}`);
  fs.writeFileSync(file, buf);
  return { file, buf };
}

export function splitText(text, max = 3800) {
  const out = [];
  let s = String(text || '');
  while (s.length > max) {
    let cut = s.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = max;
    out.push(s.slice(0, cut));
    s = s.slice(cut).trimStart();
  }
  if (s.length) out.push(s);
  return out;
}

export async function partsFromMessage(token, msg, workDir) {
  const parts = [];
  if (msg.text) parts.push({ text: msg.text });
  if (msg.caption) parts.push({ text: msg.caption });
  try {
    if (msg.photo?.length) {
      const best = msg.photo[msg.photo.length - 1];
      const { file, buf } = await downloadFile(token, best.file_id, path.join(workDir, 'in'));
      parts.lastMedia = file;
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: buf.toString('base64') } });
    } else if (msg.document) {
      const { file, buf } = await downloadFile(token, msg.document.file_id, path.join(workDir, 'in'));
      parts.lastMedia = file;
      const mime = msg.document.mime_type || '';
      if (mime.startsWith('image/')) parts.push({ inlineData: { mimeType: mime, data: buf.toString('base64') } });
      else {
        const { kind, text } = await extractText(file, mime);
        parts.push({ text: `[ملف مرفق: ${msg.document.file_name || path.basename(file)} — ${kind}]\n${text || '(بلا نص)'}` });
      }
    } else if (msg.voice || msg.audio) {
      const m = msg.voice || msg.audio;
      const { file, buf } = await downloadFile(token, m.file_id, path.join(workDir, 'in'));
      parts.lastMedia = file;
      parts.push({ inlineData: { mimeType: m.mime_type || 'audio/ogg', data: buf.toString('base64') } });
      parts.push({ text: '[رسالة صوتية — سمعها وجاوب]' });
    }
  } catch (e) {
    parts.push({ text: `[ميديا وصلات ولكن ما قدرتش نحملها: ${e.message}]` });
  }
  return parts;
}

export async function sendReply(token, chatId, replyText, outbox) {
  for (const chunk of splitText(replyText || '')) {
    await call(token, 'sendMessage', { chat_id: chatId, text: chunk, disable_web_page_preview: true });
  }
  for (const item of outbox || []) {
    try {
      if (item.type === 'image') await sendMultipart(token, 'sendPhoto', { chat_id: chatId }, 'photo', item.path);
      else if (item.type === 'audio') await sendMultipart(token, 'sendVoice', { chat_id: chatId }, 'voice', item.path);
      else if (item.type === 'video') await sendMultipart(token, 'sendVideo', { chat_id: chatId }, 'video', item.path);
      else if (item.type === 'document') await sendMultipart(token, 'sendDocument', { chat_id: chatId }, 'document', item.path);
      else if (item.type === 'sticker') await sendMultipart(token, 'sendSticker', { chat_id: chatId }, 'sticker', item.path);
    } catch (e) {
      log('telegram send item failed:', e.message);
    }
  }
}

export async function startTelegram({ token, onUpdate }) {
  let offset = 0;
  log('telegram: polling started');
  for (;;) {
    try {
      const updates = await call(token, 'getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, 60000);
      for (const u of updates || []) {
        offset = u.update_id + 1;
        const msg = u.message;
        if (!msg || msg.chat?.type === 'channel') continue;
        try { await onUpdate(msg, msg.chat.id, msg.from?.id); }
        catch (e) { log('telegram update error:', e.message); }
      }
    } catch (e) {
      log('telegram poll error:', e.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
