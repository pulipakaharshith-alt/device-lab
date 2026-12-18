// Step timeline with undo. After each burst of saves, the project's files are snapshotted into a private git
// history in ~/.devicelab/history (never the project's own git: its commits, branches and index are untouched).
// Going back restores the files of any step; it is itself a step, so it can be undone too.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';

// Never snapshotted: dependencies, build output, caches, secrets. The project's own .gitignore applies too.
const EXCLUDE = ['.lab/', '.git/', 'node_modules/', '.next/', '.nuxt/', '.svelte-kit/', '.astro/', '.turbo/', '.cache/', '.vercel/', '.expo/',
  'dist/', 'build/', 'out/', 'coverage/', 'ios/Pods/', 'ios/build/', 'android/.gradle/', 'android/app/build/', '*.log', '.DS_Store',
  '.env', '.env.*', '*.pem', '*.key', '*.p12', '*.mobileprovision', 'id_rsa*', '*.mp4', '*.mov', '*.zip'];

export function createSteps({ project, emit }) {
  const dir = join(homedir(), '.devicelab/history', `${basename(project).replace(/[^\w.-]/g, '_')}-${createHash('sha1').update(project).digest('hex').slice(0, 10)}.git`);
  const env = { ...process.env, GIT_DIR: dir, GIT_WORK_TREE: project, GIT_AUTHOR_NAME: 'Device lab', GIT_AUTHOR_EMAIL: 'lab@localhost', GIT_COMMITTER_NAME: 'Device lab', GIT_COMMITTER_EMAIL: 'lab@localhost' };
  delete env.GIT_INDEX_FILE;
  const git = (args, ms = 60_000, e = env) => new Promise((ok, bad) => {
    const p = spawn('git', ['-c', 'core.quotepath=off', '-c', 'core.autocrlf=false', ...args], { cwd: project, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    const t = setTimeout(() => p.kill('SIGKILL'), ms);
    p.on('exit', code => { clearTimeout(t); code === 0 ? ok(out) : bad(new Error(err.trim() || `git ${args[0]} failed`)); });
    p.on('error', e => { clearTimeout(t); bad(e); });
  });

  // One git operation at a time.
  let chain = Promise.resolve();
  const serial = fn => (chain = chain.then(fn, fn));

  let ready = null;
  function init() {
    return (ready ||= (async () => {
      if (!existsSync(join(dir, 'HEAD'))) {
        await mkdir(dir, { recursive: true });
        const { GIT_DIR, GIT_WORK_TREE, ...plain } = env;
        await git(['init', '-q', '--bare', dir], 60_000, plain);
        await git(['config', 'core.bare', 'false']);
      }
      await mkdir(join(dir, 'info'), { recursive: true });
      await writeFile(join(dir, 'info/exclude'), EXCLUDE.join('\n') + '\n');
    })().catch(e => { ready = null; throw e; }));
  }

  /** Saves the files as a step if anything changed. With prefix, the label lists the changed files. Returns {id, label} or null. */
  function snapshot(label, note = '', prefix = '') {
    return serial(async () => {
      await init();
      await git(['add', '-A', '.'], 180_000);
      const hasHead = await git(['rev-parse', '-q', '--verify', 'HEAD']).then(() => true, () => false);
      const files = hasHead ? (await git(['diff', '--cached', '--name-only', 'HEAD'])).split('\n').filter(Boolean) : ['*'];
      if (!files.length) return null;
      if (prefix) {
        const names = files.map(f => f.split('/').pop());
        label = `${prefix}: ${names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`}`;
      }
      await git(['commit', '-q', '--no-verify', '-m', String(label).slice(0, 200), ...(note ? ['-m', String(note).slice(0, 2000)] : [])]);
      return { id: (await git(['rev-parse', '--short', 'HEAD'])).trim(), label };
    });
  }

  async function list(limit = 60) {
    await init();
    let out;
    try { out = await git(['log', `-n${limit}`, '--name-status', '--format=%x1e%h%x09%ct%x09%s%x09%b']); } catch { return []; }
    return out.split('\x1e').filter(Boolean).map((block, i) => {
      const [head, ...rest] = block.split('\n');
      const [id, time, label, note] = head.split('\t');
      const files = rest.map(l => l.split('\t')).filter(p => p.length >= 2).map(([st, ...f]) => ({ status: st[0], path: f[f.length - 1] }));
      return { id, time: Number(time) * 1000, label, note: (note || '').trim(), files, current: i === 0 };
    });
  }

  /** What one step changed, as a patch (capped, so a big generated file cannot flood the wall). */
  async function diff(id) {
    await init();
    if (!/^[0-9a-f]{4,40}$/.test(String(id))) throw new Error('bad step id');
    const out = await git(['show', '--format=', '--no-color', '--find-renames', '--stat=80', '--patch', '--unified=2', id]);
    return out.length > 60_000 ? out.slice(0, 60_000) + '\n… (cut here: the change is too long to show)' : out;
  }

  /** Puts the files back as they were at a step. What is there now is saved first, so this can be undone. */
  async function restore(id, who) {
    if (!/^[0-9a-f]{4,40}$/i.test(String(id))) throw new Error('Unknown step');
    await snapshot('Before going back', who ? `by ${who}` : '');
    return serial(async () => {
      const target = (await git(['rev-parse', '--verify', `${id}^{commit}`])).trim();
      // Files that only exist after that step are removed; everything else is put back as it was.
      const added = (await git(['diff', '--name-only', '--diff-filter=A', target, 'HEAD'])).split('\n').filter(Boolean);
      for (const f of added) {
        const full = resolve(project, f);
        if (full.startsWith(project + sep)) await rm(full, { force: true });
      }
      await git(['checkout', target, '--', '.'], 180_000);
      const label = (await git(['log', '-1', '--format=%s', target])).trim();
      const changed = (await git(['diff', '--name-only', 'HEAD'])).split('\n').filter(Boolean).length;
      await git(['add', '-A', '.'], 180_000);
      await git(['commit', '-q', '--no-verify', '--allow-empty', '-m', `Went back to: ${label}`.slice(0, 200), '-m', `step ${id}${who ? ` by ${who}` : ''}`]);
      return { label, changed, removed: added };
    });
  }

  // Saves after a burst of edits: 2.5 s with no new save, or every 15 s during a long burst.
  const pending = new Set();
  let timer = null, first = 0, lastAgent = '', lastRequest = '';
  function changed(file) {
    if (!file) return;
    pending.add(relative(project, resolve(project, file)).split(sep).join('/'));
    first ||= Date.now();
    clearTimeout(timer);
    timer = setTimeout(flush, Date.now() - first > 15_000 ? 0 : 2500);
  }
  function flush() {
    if (!pending.size) return;
    pending.clear(); first = 0;
    // The label comes from what git saw changed, so editors' temporary files never show up.
    snapshot('', lastRequest ? `request: ${lastRequest}` : '', lastAgent || 'Saved').then(r => { if (r) emit('step', r.label, 'Steps'); }).catch(() => {});
  }

  return {
    dir, snapshot, list, restore, changed, diff,
    setAgent: a => { lastAgent = a || ''; },
    setRequest: r => { lastRequest = String(r || '').slice(0, 300); },
  };
}
