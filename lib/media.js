import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ensureDir, log } from './util.js';
import { generate } from './gemini.js';

const IMAGE_MODELS = ['gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image', 'gemini-3-pro-image'];
const TTS_MODELS = ['gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'];

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => resolve({ ok: !err, out: stdout || '', err: (stderr || '') + (err ? String(err) : '') }));
  });
}

export async function generateImage(prompt, outDir, { aspect = '1:1' } = {}) {
  ensureDir(outDir);
  let lastErr = null;
  for (const model of IMAGE_MODELS) {
    try {
      const out = await generate({
        model,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        temperature: 1,
        timeoutMs: 180000,
      }).catch(async () => {
        // image models need responseModalities IMAGE; call raw
        return await rawImageCall(model, prompt);
      });
      const data = out?.parts?.find((p) => p.inlineData)?.inlineData;
      if (data?.data) {
        const ext = (data.mimeType || 'image/png').includes('jpeg') ? 'jpg' : 'png';
        const file = path.join(outDir, `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`);
        fs.writeFileSync(file, Buffer.from(data.data, 'base64'));
        return { file, model };
      }
    } catch (e) {
      lastErr = e;
      if (e.status === 429) continue;
    }
  }
  // Free fallback: Pollinations (no key needed, no nologo — that one needs a paid token)
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const seed = Math.floor(Math.random() * 1e6);
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&seed=${seed}`;
      const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 5000) {
          const file = path.join(outDir, `img-${Date.now()}-pollinations.jpg`);
          fs.writeFileSync(file, buf);
          return { file, model: 'pollinations' };
        }
      } else {
        lastErr = new Error(`pollinations ${r.status}`);
      }
    } catch (e) { lastErr = e; }
    await new Promise((res) => setTimeout(res, 2500));
  }
  throw new Error(`توليد التصاور ما خدامش دابا (${lastErr?.message?.slice(0, 120) || 'quota'})`);
}

async function rawImageCall(model, prompt) {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE'] } }),
    signal: AbortSignal.timeout(180000),
  });
  if (!r.ok) {
    const e = new Error(`image ${r.status}: ${(await r.text()).slice(0, 200)}`);
    e.status = r.status;
    throw e;
  }
  const j = await r.json();
  const parts = j.candidates?.[0]?.content?.parts || [];
  return { parts, text: '', calls: [] };
}

export async function tts(text, outDir, { voice = 'Kore' } = {}) {
  ensureDir(outDir);
  let lastErr = null;
  for (const model of TTS_MODELS) {
    try {
      const key = (process.env.GEMINI_API_KEY || '').trim();
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (!r.ok) { lastErr = new Error(`tts ${r.status}`); continue; }
      const raw = await r.text();
      const chunks = [];
      let rate = 24000;
      for (const line of raw.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try {
          const j = JSON.parse(line.slice(6));
          for (const p of j.candidates?.[0]?.content?.parts || []) {
            if (p.inlineData?.data) {
              chunks.push(Buffer.from(p.inlineData.data, 'base64'));
              const m = /rate=(\d+)/.exec(p.inlineData.mimeType || '');
              if (m) rate = Number(m[1]);
            }
          }
        } catch {}
      }
      if (!chunks.length) continue;
      const pcm = Buffer.concat(chunks);
      const stamp = Date.now();
      const pcmFile = path.join(outDir, `tts-${stamp}.pcm`);
      const oggFile = path.join(outDir, `tts-${stamp}.ogg`);
      fs.writeFileSync(pcmFile, pcm);
      const conv = await run('ffmpeg', ['-y', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', pcmFile, '-c:a', 'libopus', '-b:a', '48k', '-ar', '48000', '-ac', '1', oggFile]);
      fs.unlinkSync(pcmFile);
      if (conv.ok && fs.existsSync(oggFile)) return { file: oggFile, model, seconds: Math.round(pcm.length / 2 / rate) };
      lastErr = new Error('ffmpeg opus failed: ' + conv.err.slice(0, 120));
    } catch (e) { lastErr = e; }
  }
  throw new Error(`TTS ما خدامش (${lastErr?.message?.slice(0, 120)})`);
}

export async function makeVideo({ images, audio, outDir, secondsPerImage = 4, size = '720x1280' }) {
  ensureDir(outDir);
  const out = path.join(outDir, `video-${Date.now()}.mp4`);
  if (!images?.length) throw new Error('ما كاينش تصاور');
  const args = ['-y'];
  for (const img of images) args.push('-loop', '1', '-t', String(secondsPerImage), '-i', img);
  const audioIdx = images.length;
  if (audio) args.push('-i', audio);
  const [W, H] = size.split('x');
  const filters = images.map((_, i) => `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v${i}]`).join(';');
  const concat = images.map((_, i) => `[v${i}]`).join('') + `concat=n=${images.length}:v=1:a=0[vout]`;
  args.push('-filter_complex', `${filters};${concat}`, '-map', '[vout]');
  if (audio) args.push('-map', `${audioIdx}:a`, '-shortest', '-c:a', 'aac');
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);
  const r = await run('ffmpeg', args);
  if (!r.ok || !fs.existsSync(out)) throw new Error('ffmpeg failed: ' + r.err.split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300));
  return out;
}

export { run as runCmd };

// ---- media conversions (ported from hirobot's tools) ----

export async function makeSticker(srcPath, outDir) {
  ensureDir(outDir);
  const out = path.join(outDir, `sticker-${Date.now()}.webp`);
  const isVideo = /\.(mp4|webm|mkv|mov|gif)$/i.test(srcPath);
  const args = isVideo
    ? ['-y', '-t', '6', '-i', srcPath, '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '60', '-loop', '0', '-an', out]
    : ['-y', '-i', srcPath, '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '70', out];
  const r = await run('ffmpeg', args);
  if (!r.ok || !fs.existsSync(out)) throw new Error('ما قدرتش نصاوب الستيكر: ' + r.err.slice(0, 200));
  return out;
}

export async function toAudio(srcPath, outDir, format = 'mp3') {
  ensureDir(outDir);
  const out = path.join(outDir, `audio-${Date.now()}.${format}`);
  const args = format === 'ogg'
    ? ['-y', '-i', srcPath, '-vn', '-c:a', 'libopus', '-b:a', '48k', '-ar', '48000', '-ac', '1', out]
    : ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', out];
  const r = await run('ffmpeg', args);
  if (!r.ok || !fs.existsSync(out)) throw new Error('ما قدرتش نحول الصوت: ' + r.err.slice(0, 200));
  return out;
}

export async function resizeImage(srcPath, outDir, width = 800, height = 0) {
  ensureDir(outDir);
  const out = path.join(outDir, `resized-${Date.now()}${path.extname(srcPath) || '.jpg'}`);
  const scale = height ? `${width}:${height}` : `${width}:-1`;
  const r = await run('ffmpeg', ['-y', '-i', srcPath, '-vf', `scale=${scale}`, out]);
  if (!r.ok || !fs.existsSync(out)) throw new Error('ما قدرتش نبدل الحجم: ' + r.err.slice(0, 200));
  return out;
}

export async function probeMedia(srcPath) {
  const r = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size,format_name', '-show_entries', 'stream=codec_type,codec_name,width,height', '-of', 'json', srcPath]);
  if (!r.ok) throw new Error('ffprobe failed');
  return JSON.parse(r.out);
}
