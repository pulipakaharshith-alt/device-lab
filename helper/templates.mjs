// Website templates: original starting points (one self-contained index.html each) that a user or their AI
// can start a new site from. They live in ../templates, next to the helper (and in the Mac app's resources).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '../templates');

export function listTemplates() {
  try {
    const all = JSON.parse(readFileSync(join(TEMPLATES, 'index.json'), 'utf8')).templates || [];
    return all.filter(t => existsSync(join(TEMPLATES, t.id, 'index.html')));
  } catch { return []; }
}

/** The file to serve for /templates/<id>/..., or null. Only files inside a listed template. */
export function templateFile(pathname) {
  const m = String(pathname).match(/^\/templates\/([a-z0-9-]+)\/?([A-Za-z0-9._/-]*)$/);
  if (!m || !listTemplates().some(t => t.id === m[1]) || m[2].includes('..')) return null;
  const f = join(TEMPLATES, m[1], m[2] || 'index.html');
  return existsSync(f) ? f : null;
}

/** Files in the project that a template would overwrite or clash with (a site already there). */
export function siteFiles(project) {
  return ['index.html', 'package.json'].filter(f => existsSync(join(project, f)));
}

/** Copies a template into the project. Refuses to overwrite an existing site unless replace is true. */
export function useTemplate(project, id, { replace = false } = {}) {
  const t = listTemplates().find(x => x.id === id);
  if (!t) throw new Error(`No template "${id}". Templates: ${listTemplates().map(x => x.id).join(', ')}`);
  const clash = siteFiles(project);
  if (clash.includes('package.json')) throw new Error('This project already uses a framework (package.json). Templates are plain HTML: start a new, empty project to use one.');
  if (clash.length && !replace) throw new Error(`This project already has a site (${clash.join(', ')}). Start a new project for a template, or pass replace: true to put the template's index.html in place of the current one.`);
  const copy = (from, to) => {
    for (const e of readdirSync(from, { withFileTypes: true })) {
      if (e.isDirectory()) { mkdirSync(join(to, e.name), { recursive: true }); copy(join(from, e.name), join(to, e.name)); }
      else copyFileSync(join(from, e.name), join(to, e.name));
    }
  };
  copy(join(TEMPLATES, id), project);
  return t;
}
