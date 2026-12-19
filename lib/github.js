/**
 * GitHub access uses a fine-grained token (selected repositories, Contents: read & write only)
 * supplied through a GitHub Actions secret. It is never written to the repo or the data repo.
 */
export function getToken() { return String(process.env.GITHUB_TOKEN_LINA || '').trim(); }
export function hasToken() { return !!getToken(); }

export async function ghApi(p, { method = 'GET', body } = {}) {
  const token = getToken();
  if (!token) throw new Error('GitHub مازال ماشي مربوط');
  const r = await fetch(`https://api.github.com${p}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'LINA-agent' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const txt = await r.text();
  let json = null;
  try { json = JSON.parse(txt); } catch {}
  if (!r.ok) throw new Error(`github ${method} ${p}: ${r.status} ${(json && json.message) || txt.slice(0, 120)}`);
  return json;
}

export async function whoami() { return await ghApi('/user'); }

export async function listRepos(limit = 20) {
  const repos = await ghApi('/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator');
  return (repos || []).slice(0, limit).map((r) => ({ full_name: r.full_name, private: r.private, pushed_at: r.pushed_at }));
}

export async function putFile(owner, repo, filePath, contentBase64, message) {
  let sha;
  try {
    const cur = await ghApi(`/repos/${owner}/${repo}/contents/${encodeURIComponent(filePath)}`);
    sha = cur?.sha;
  } catch {}
  return await ghApi(`/repos/${owner}/${repo}/contents/${encodeURIComponent(filePath)}`, {
    method: 'PUT',
    body: { message: message || `update ${filePath}`, content: contentBase64, sha },
  });
}

export async function getFile(owner, repo, filePath) {
  const r = await ghApi(`/repos/${owner}/${repo}/contents/${encodeURIComponent(filePath)}`);
  return Buffer.from(r.content || '', 'base64').toString('utf8');
}
