// Sign in with GitHub using GitHub's device flow: the app shows a short code, the user types it on github.com,
// and GitHub gives the app a token. No server and no password typed into Device lab. The token is kept
// encrypted with the Mac keychain (Electron safeStorage) and given to git only per command, never written to
// a repository's config.
const WEB = process.env.DEVICE_LAB_GH_WEB || 'https://github.com';
const API = process.env.DEVICE_LAB_GH_API || 'https://api.github.com';
// repo: create private repos and push to them. read:user: show who is signed in.
export const SCOPES = 'repo read:user';

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && !j.error) j.error = r.status === 404 ? 'not_found' : `GitHub answered ${r.status}`;
  return j;
}

/** Step 1: a code for the user to type at github.com/login/device. */
export async function startLogin(clientId) {
  const j = await post(`${WEB}/login/device/code`, { client_id: clientId, scope: SCOPES });
  if (j.error === 'device_flow_disabled') throw new Error('GitHub sign-in is switched off for this app: tick "Enable Device Flow" in the GitHub OAuth App settings.');
  if (j.error === 'incorrect_client_credentials' || j.error === 'unauthorized_client' || /not.?found/i.test(j.error)) throw new Error('GitHub does not know this app (githubClientId in config.json is wrong). Copy the Client ID again from the GitHub OAuth App page.');
  if (j.error) throw new Error(j.error_description || j.error);
  return { deviceCode: j.device_code, userCode: j.user_code, uri: j.verification_uri || `${WEB}/login/device`, interval: Number(j.interval) || 5, expiresAt: Date.now() + (Number(j.expires_in) || 900) * 1000 };
}

/** Step 2: wait until the user has typed the code and approved. Resolves with the token. */
export async function waitForToken(clientId, login, isCancelled = () => false) {
  let wait = login.interval;
  while (Date.now() < login.expiresAt) {
    await new Promise(r => setTimeout(r, wait * 1000));
    if (isCancelled()) throw new Error('Cancelled');
    const j = await post(`${WEB}/login/oauth/access_token`, { client_id: clientId, device_code: login.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
    if (j.access_token) return j.access_token;
    if (j.error === 'authorization_pending') continue;
    if (j.error === 'slow_down') { wait = Number(j.interval) || wait + 5; continue; }
    if (j.error === 'access_denied') throw new Error('You chose not to allow Device lab on GitHub.');
    if (j.error === 'expired_token') break;
    throw new Error(j.error_description || j.error || 'GitHub sign-in failed');
  }
  throw new Error('The code expired. Press Sign in again.');
}

export async function api(token, path, opts = {}) {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) } });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error(j?.message || `GitHub answered ${r.status}`); e.status = r.status; throw e; }
  return j;
}
export const me = token => api(token, '/user');
/** The user's repos, most recently pushed first. */
export async function repos(token) {
  const list = await api(token, '/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member');
  return list.map(r => ({ full: r.full_name, name: r.name, private: r.private, pushed: r.pushed_at, description: r.description || '' }));
}

export const remoteUrl = full => `${WEB}/${full}.git`;
/** True when a remote URL points at GitHub over HTTPS (the token is only ever sent there). */
export const isGitHubHttps = url => String(url).startsWith(`${WEB}/`);

/** Make a private repo in the user's account. If it already exists, use it. */
export async function createRepo(token, name) {
  try { return (await api(token, '/user/repos', { method: 'POST', body: JSON.stringify({ name, private: true }) })).full_name; }
  catch (e) {
    if (e.status !== 422) throw e;
    const u = await me(token);
    const r = await api(token, `/repos/${u.login}/${name}`);
    return r.full_name;
  }
}

/** Environment for one git command that authenticates to github.com with the token. */
export function gitAuthEnv(token) {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `http.${WEB}/.extraheader`, GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
}
