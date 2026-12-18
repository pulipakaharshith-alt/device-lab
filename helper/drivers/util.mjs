// Small helpers shared by the device drivers: running commands, temp files, PNG sizes, placeholders.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Run a program (no shell). Resolves with stdout; rejects with a readable message. */
export function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, {
      maxBuffer: 64 * 1024 * 1024,
      timeout: opts.timeout ?? 60_000,
      encoding: opts.binary ? 'buffer' : 'utf8',
      cwd: opts.cwd,
      env: opts.env ?? process.env,
    }, (err, stdout, stderr) => {
      if (err) {
        const why = String(stderr || '').trim() || err.message;
        const e = new Error(`${cmd} ${args.join(' ')}: ${why}`.slice(0, 800));
        e.stdout = stdout; e.stderr = String(stderr || ''); e.code = err.code;
        return reject(e);
      }
      resolve(stdout);
    });
    if (opts.input != null) { child.stdin.write(opts.input); child.stdin.end(); }
  });
}

/** Run a shell command line, calling onLine for each output line. Resolves {code, output}. */
export function runShell(command, { cwd, onLine, timeout = 20 * 60_000 } = {}) {
  return new Promise(resolve => {
    const child = spawn('/bin/sh', ['-c', command], { cwd, env: process.env });
    let output = '', partial = '';
    const take = buf => {
      const s = buf.toString();
      output += s;
      if (output.length > 400_000) output = output.slice(-300_000);
      partial += s;
      const lines = partial.split('\n');
      partial = lines.pop();
      if (onLine) for (const l of lines) if (l.trim()) onLine(l);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const t = setTimeout(() => { child.kill('SIGTERM'); output += '\n[device lab] stopped: took longer than the time limit\n'; }, timeout);
    child.on('error', err => { clearTimeout(t); resolve({ code: 127, output: output + String(err.message) }); });
    child.on('close', code => { clearTimeout(t); if (partial.trim() && onLine) onLine(partial); resolve({ code: code ?? 1, output }); });
  });
}

export async function which(cmd) {
  try { return (await run('/usr/bin/which', [cmd], { timeout: 5000 })).trim() || null; } catch { return null; }
}

/** Gives a temp path to a callback that writes a file there, then returns the file's bytes. */
export async function viaTempFile(name, write) {
  const dir = await mkdtemp(join(tmpdir(), 'device-lab-'));
  const file = join(dir, name);
  try { await write(file); return await readFile(file); }
  finally { rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

export function pngSize(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

const xml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/** An SVG shown in place of a screen that is off or failed. */
export function placeholder(w, h, title, sub = '') {
  const lines = String(sub).match(/.{1,38}(\s|$)/g) || [];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="100%" height="100%" fill="#0b0b10"/>` +
    `<text x="50%" y="44%" fill="#ffffff" font-family="Helvetica,Arial" font-size="${Math.round(w / 16)}" font-weight="700" text-anchor="middle">${xml(title)}</text>` +
    lines.slice(0, 6).map((l, i) => `<text x="50%" y="${50 + i * 4.2}%" fill="#e6f5c8" font-family="Helvetica,Arial" font-size="${Math.round(w / 26)}" text-anchor="middle">${xml(l.trim())}</text>`).join('') +
    `</svg>`;
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
