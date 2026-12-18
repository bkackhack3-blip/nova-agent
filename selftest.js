import fs from 'node:fs';
import path from 'node:path';
import { Memory } from './lib/memory.js';
import { Reminders, Tasks, parseWhen, localNow } from './lib/tools.js';
import { runAgent } from './lib/agent.js';
import { buildFile } from './lib/office.js';
import { tts } from './lib/media.js';
import { webSearch } from './lib/search.js';

const DATA_DIR = process.env.DATA_DIR || './data-test';
const WORK_DIR = process.env.WORK_DIR || './work-test';
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(WORK_DIR, 'out'), { recursive: true });

const memory = new Memory(DATA_DIR);
const reminders = new Reminders(path.join(DATA_DIR, 'reminders.json'));
const tasks = new Tasks(path.join(DATA_DIR, 'tasks.json'));
const ctx = { chatId: 'selftest@s.whatsapp.net', isOwner: true, memory, dataDir: DATA_DIR, workDir: WORK_DIR, outbox: [], reminders, tasks };

const which = process.argv[2] || 'all';
console.log('local now:', JSON.stringify(localNow()));
if (which === 'search' || which === 'all') {
  const r = await webSearch('maroc meteo demain');
  console.log('SEARCH engine:', r.engine, 'count:', r.results.length, r.results[0]?.url || '');
}
if (which === 'pdf' || which === 'all') {
  const f = await buildFile('pdf', { title: 'اختبار', filename: 'test', sections: [{ heading: 'قسم', body: 'مرحبا، هادي تجربة بالعربية.' }] }, path.join(WORK_DIR, 'out'));
  console.log('PDF:', f, fs.statSync(f).size);
}
if (which === 'tts' || which === 'all') {
  const t = await tts('السلام عليكم، أنا نوفا، وكيلك الذكي.', path.join(WORK_DIR, 'out'));
  console.log('TTS:', t.file, fs.statSync(t.file).size);
}
if (which === 'when') {
  console.log('parseWhen 09:30 =', parseWhen('09:30')?.toISOString());
  console.log('parseWhen +2h =', parseWhen('+2h')?.toISOString());
}
if (which === 'agent' || which === 'all') {
  const { reply, usedModel } = await runAgent({ ctx, userParts: [{ text: 'عيط ليا شنو كاين فالعالم دابا فالأخبار؟ استعمل البحث.' }] });
  console.log('MODEL:', usedModel);
  console.log('REPLY:', reply.slice(0, 600));
  console.log('OUTBOX:', ctx.outbox.map((o) => o.type));
}
