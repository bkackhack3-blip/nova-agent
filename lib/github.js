import fs from 'node:fs';
import path from 'node:path';
import { log } from './util.js';

const CLIENT_ID = process.env.GITHUB_CLIENT_ID || 'Ov23li2YfDhW7BBH175i';
const SCOPES = 'repo workflow read:user';

export function tokenPath(dataDir) { return path.join(dataDir, 'secrets', 'github.json'); }

export function loadToken(dataDir) {
  try { return JSON.parse(fs.readFileSync(tokenPath(dataDir), 'utf8')); } catch { return null; }
}

export function saveToken(dataDir, obj) {
  const p = tokenPath(dataDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), { mode: 0o600 });
}

export async function startDeviceFlow() {
  const r = await fetch('https://github.com/login/device/code', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, scope: SCOPES }).toString(),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json();
  if (!j.device_code) throw new Error('github device flow: ' + JSON.stringify(j).slice(0, 200));
  return j;
}

export async function pollDeviceToken(deviceCode) {
  const r = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }).toString(),
    signal: AbortSignal.timeout(20000),
  });
  return await r.json();
}

export async function ghApi(token, p, { method = 'GET', body } = {}) {
  const r = await fetch(`https://api.github.com${p}`, {
    method,
    headers: { Authorization: `token ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'LINA-agent' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const txt = await r.text();
  let json = null;
  try { json = JSON.parse(txt); } catch {}
  if (!r.ok) throw new Error(`github ${method} ${p}: ${r.status} ${(json && json.message) || txt.slice(0, 120)}`);
  return json;
}

export async function whoami(token) { return await ghApi(token, '/user'); }

export async function listRepos(token, limit = 20) {
  const repos = await ghApi(token, '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator');
  return (repos || []).slice(0, limit).map((r) => ({ full_name: r.full_name, private: r.private, pushed_at: r.pushed_at }));
}

export async function createRepo(token, name, isPrivate = true, description = '') {
  return await ghApi(token, '/user/repos', { method: 'POST', body: { name, private: isPrivate, description, auto_init: true } });
}

export async function putFile(token, owner, repo, filePath, contentBase64, message) {
  let sha;
  try {
    const cur = await ghApi(token, `/repos/${owner}/${repo}/contents/${encodeURIComponent(filePath)}`);
    sha = cur?.sha;
  } catch {}
  return await ghApi(token, `/repos/${owner}/${repo}/contents/${encodeURIComponent(filePath)}`, {
    method: 'PUT',
    body: { message: message || `update ${filePath}`, content: contentBase64, sha },
  });
}
