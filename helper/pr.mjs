// Pull requests with proof: commit the work on its own branch, push it and open a GitHub pull request whose
// description shows the website at desktop, tablet and phone width, so whoever reviews it sees what changed.
//
// The screenshots are stored in the same repo on a separate branch, device-lab-screens, which never mixes with
// the app's own history. Their links work for anyone who can see the repo (private repos included).
const SCREENS_BRANCH = 'device-lab-screens';
const VIEWS = [['desktop', 'Desktop'], ['tablet', 'Tablet'], ['phone', 'Phone']];

/** "https://github.com/me/shop.git", "git@github.com:me/shop.git" → "me/shop". */
export function repoFromRemote(url) {
  const m = String(url || '').trim().match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : '';
}

export function branchName(title, taken = () => false) {
  const slug = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'changes';
  let name = `device-lab/${slug}`, n = 2;
  while (taken(name)) name = `device-lab/${slug}-${n++}`;
  return name;
}

export function screensMarkdown(full, shots, sha) {
  if (!shots.length) return '';
  const cells = shots.map(s => `![${s.label} ${s.w}px](https://github.com/${full}/blob/${SCREENS_BRANCH}/${s.path.split('/').map(encodeURIComponent).join('/')}?raw=true)`);
  return `### Screens\n\n| ${shots.map(s => `${s.label} (${s.w}px)`).join(' | ')} |\n|${shots.map(() => '---').join('|')}|\n| ${cells.join(' | ')} |\n\n<sub>Taken by [Device lab](https://findvyb.com/devicelab) at ${sha.slice(0, 7)}.</sub>`;
}

/**
 * deps: { project, run, git(args) → string, gitPush(message, who, files) → {ok, output}, web, emit, token, github }
 */
export function createPullRequests(deps) {
  const { project, run, git, gitPush, web, emit, token, github } = deps;

  // GitHub's REST API with the Device lab login, or GitHub CLI's login when the user set that up instead.
  async function api(method, path, body) {
    if (token) return github.api(token, path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    try {
      const out = await run('gh', ['api', '-X', method, path, ...(body ? ['--input', '-'] : [])], { cwd: project, timeout: 60_000, input: body ? JSON.stringify(body) : null });
      return out.trim() ? JSON.parse(out) : null;
    } catch (e) {
      const m = String(e.stdout || '').match(/"message"\s*:\s*"([^"]+)"/);
      const err = new Error(m ? m[1] : e.message); err.status = /HTTP 404/.test(e.message) ? 404 : /HTTP 422/.test(e.message) ? 422 : 0; throw err;
    }
  }

  async function repo() {
    if (process.env.DEVICE_LAB_GH_REPO) return process.env.DEVICE_LAB_GH_REPO;
    return repoFromRemote(await git(['remote', 'get-url', 'origin']));
  }

  async function signedIn() {
    if (token) return true;
    try { await run('gh', ['auth', 'status'], { cwd: project, timeout: 15_000 }); return true; } catch { return false; }
  }

  // Screenshots of the running website, saved on the screens branch through GitHub's API (nothing touches
  // the project's files or its branches).
  async function uploadScreens(full, branch, sha) {
    if (web.status().state !== 'running') return [];
    const shots = [];
    for (const [view, label] of VIEWS) {
      try { const png = await web.screenshot(view, '/'); shots.push({ view, label, w: web.views[view].w, png, path: `${branch}/${sha.slice(0, 7)}-${view}.png` }); }
      catch { /* a view that fails is left out */ }
    }
    if (!shots.length) return [];
    let parent = null, baseTree = null;
    try { parent = (await api('GET', `/repos/${full}/git/ref/heads/${SCREENS_BRANCH}`)).object.sha; baseTree = (await api('GET', `/repos/${full}/git/commits/${parent}`)).tree.sha; }
    catch (e) { if (e.status !== 404) throw e; }
    const tree = [];
    for (const s of shots) {
      const blob = await api('POST', `/repos/${full}/git/blobs`, { content: s.png.toString('base64'), encoding: 'base64' });
      tree.push({ path: s.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const t = await api('POST', `/repos/${full}/git/trees`, { ...(baseTree ? { base_tree: baseTree } : {}), tree });
    const c = await api('POST', `/repos/${full}/git/commits`, { message: `Screens for ${branch} at ${sha.slice(0, 7)}`, tree: t.sha, parents: parent ? [parent] : [] });
    if (parent) await api('PATCH', `/repos/${full}/git/refs/heads/${SCREENS_BRANCH}`, { sha: c.sha, force: false });
    else await api('POST', `/repos/${full}/git/refs`, { ref: `refs/heads/${SCREENS_BRANCH}`, sha: c.sha });
    return shots;
  }

  async function open({ title, body = '', files, who = 'AI' }) {
    title = String(title || '').trim().slice(0, 200) || 'Changes from Device lab';
    if (!(await signedIn())) return { ok: false, output: 'A pull request needs GitHub: ask the user to press "Sign in with GitHub" in the Device lab window (section 2).' };
    const full = await repo();
    if (!full) return { ok: false, output: 'This project is not on GitHub yet. Call git_push once (it makes a private repo), then make the changes and open the pull request.' };
    const info = await api('GET', `/repos/${full}`);
    const base = info.default_branch || 'main';

    // Work on its own branch. Uncommitted changes come along to the new branch.
    let branch = await git(['branch', '--show-current']);
    if (!branch || branch === base || branch === SCREENS_BRANCH) {
      const local = (await git(['branch', '--format=%(refname:short)'])).split('\n');
      branch = branchName(title, n => local.includes(n));
      await run('git', ['switch', '-c', branch], { cwd: project, timeout: 30_000 });
      emit('agent', `Working on a new branch: ${branch}`, who);
    }
    const pushed = await gitPush(title, who, files);
    if (!pushed.ok) return pushed;
    const sha = await git(['rev-parse', 'HEAD']);

    let shots = [], note = '';
    try { shots = await uploadScreens(full, branch, sha); if (!shots.length) note = 'The website is not running, so there are no screens in it (call start_website first next time).'; }
    catch (e) { note = `Could not add the screens: ${e.message}`; }
    const screens = screensMarkdown(full, shots, sha);

    let pr, updated = false;
    try {
      pr = await api('POST', `/repos/${full}/pulls`, { title, head: branch, base, body: [String(body || '').trim(), screens].filter(Boolean).join('\n\n') });
    } catch (e) {
      if (e.status !== 422) return { ok: false, output: `${pushed.output}\nPushed, but GitHub did not open the pull request: ${e.message}` };
      const owner = full.split('/')[0];
      [pr] = await api('GET', `/repos/${full}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`) || [];
      if (!pr) return { ok: false, output: `${pushed.output}\nPushed, but GitHub did not open the pull request: ${e.message}` };
      if (screens) await api('POST', `/repos/${full}/issues/${pr.number}/comments`, { body: `Updated: ${title}\n\n${screens}` });
      updated = true;
    }
    emit('ok', `${updated ? 'Updated' : 'Opened'} a pull request${shots.length ? ' with screens' : ''} · ${pr.html_url}`, who);
    return { ok: true, url: pr.html_url, branch, screens: shots.length, output: `${pushed.output}\n${updated ? `Pushed to the open pull request #${pr.number} and added the new screens to it` : `Opened pull request #${pr.number}`}: ${pr.html_url}${shots.length ? ` (with ${shots.map(s => s.view).join(', ')} screens)` : ''}.${note ? `\n${note}` : ''}\nThe project is now on branch ${branch}. Tell the user the link.` };
  }

  return { open };
}

