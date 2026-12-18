import { execFile } from 'node:child_process';
import { log } from './util.js';

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: (stdout || '') + (stderr || '') });
    });
  });
}

export function makeSyncer(dataDir, { intervalMs = 120000 } = {}) {
  let busy = false;
  let timer = null;

  async function syncOnce(reason = 'sync') {
    if (busy) return;
    busy = true;
    try {
      // pick up changes made remotely (e.g. a pending device-flow file)
      await run('git', ['pull', '--rebase', '--autostash', 'origin', 'HEAD'], dataDir);
      await run('git', ['add', '-A'], dataDir);
      const st = await run('git', ['status', '--porcelain'], dataDir);
      if (!st.out.trim()) return;
      await run('git', ['-c', 'user.email=agent@users.noreply.github.com', '-c', 'user.name=nova-agent', 'commit', '-m', `${reason} ${new Date().toISOString()}`], dataDir);
      const push = await run('git', ['push', 'origin', 'HEAD'], dataDir);
      if (!push.ok) log('sync push failed:', push.out.slice(0, 200).replace(/https:\/\/[^@\s]+@/g, 'https://***@'));
    } catch (e) {
      log('sync error:', e.message);
    } finally {
      busy = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { syncOnce('auto'); }, intervalMs);
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  return { syncOnce, start, stop };
}
