import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, nowISO } from './util.js';

const MAX_HISTORY = 40;

export class Memory {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'memory');
    ensureDir(this.dir);
    this.factsPath = path.join(this.dir, 'facts.json');
    this.facts = this.readJSON(this.factsPath, { facts: [], profile: '' });
  }

  readJSON(p, def) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; }
  }
  writeJSON(p, v) {
    ensureDir(path.dirname(p));
    fs.writeFileSync(p, JSON.stringify(v, null, 2));
  }

  saveFacts() { this.writeJSON(this.factsPath, this.facts); }

  addFact(text, source = 'agent') {
    const t = String(text || '').trim();
    if (!t) return 'empty';
    if (this.facts.facts.some((f) => f.text.toLowerCase() === t.toLowerCase())) return 'already known';
    this.facts.facts.push({ text: t, source, ts: nowISO() });
    if (this.facts.facts.length > 400) this.facts.facts = this.facts.facts.slice(-400);
    this.saveFacts();
    return 'saved';
  }

  setProfile(text) {
    this.facts.profile = String(text || '').slice(0, 4000);
    this.saveFacts();
  }

  factsText(limit = 120) {
    const list = this.facts.facts.slice(-limit).map((f) => `- ${f.text}`).join('\n');
    return list;
  }

  historyPath(chatId) {
    const safe = Buffer.from(chatId).toString('base64url');
    return path.join(this.dir, 'history', `${safe}.json`);
  }

  loadHistory(chatId) {
    return this.readJSON(this.historyPath(chatId), { messages: [] }).messages;
  }

  saveHistory(chatId, messages) {
    const trimmed = messages.slice(-MAX_HISTORY);
    this.writeJSON(this.historyPath(chatId), { messages: trimmed });
  }
}
