/*
 * Daily Journal: one hotkey per journal type opens its entry from any vault, made from a
 * Markdown template that an agent keeps. The first type is the daily journal; any other
 * (a blog journal, say) is a settings entry plus a template, with no code.
 * No build step: this file is the plugin. Schema and rules: README.md beside this file.
 */
'use strict';

const obsidian = require('obsidian');
const fs = require('fs');
const os = require('os');
const path = require('path');

// A path that starts with / or ~ is a full path; any other is inside the vault you're in.
// `template` may be a list of paths, tried in order (so a template can move without a gap).
// `templates` are the ones to choose from for a new entry: files, or folders of them.
const DEFAULT_SETTINGS = {
  journals: [
    { id: 'daily', command: "Open today's journal", folder: 'journal', template: 'journal/TEMPLATE.md', icon: 'book-open' },
    { id: 'blog', command: 'New blog journal', folder: 'blog', template: 'templates/blog-journal.md', icon: 'pencil' },
  ],
};
const DEFAULT_SCHEMA = { name: '', filename: 'YYYY-MM-DD', subfolder: '', dayStartsAt: '00:00', prompt: '' };
const MAX_DEPTH = 4; // how deep under a type's folder entries are looked for
const FALLBACK_TEMPLATE = '# {{date:dddd, MMMM D, YYYY}}\n\n{{previous}}\n';
const SCHEMA_KEY = 'journal-template';
const SLUG_MAX = 60;

// ---------------------------------------------------------------------------
// The template schema and settings. Pure functions, tested in tests/daily-journal.test.js.
// ---------------------------------------------------------------------------

/** A setting's value as written: what's inside its quotes, or the text before a comment. */
function settingValue(written) {
  const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(written);
  return quoted ? quoted[2] : written.replace(/(^|\s+)#.*$/, '');
}

/**
 * Split a template into its settings (the `journal-template:` block) and the text to render.
 * declared: whether it has that block at all.
 */
function parseTemplate(raw) {
  const text = String(raw).replace(/\r\n/g, '\n');
  const schema = Object.assign({}, DEFAULT_SCHEMA);
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { schema, text, declared: false };
  const kept = [];
  let inBlock = false;
  let declared = false;
  for (const line of match[1].split('\n')) {
    if (line.startsWith(SCHEMA_KEY + ':')) {
      inBlock = true;
      declared = true;
      continue;
    }
    if (inBlock && /^\s+\S/.test(line)) {
      const pair = /^\s+([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(line);
      if (pair) schema[pair[1]] = settingValue(pair[2]);
      continue;
    }
    inBlock = false;
    kept.push(line);
  }
  const rest = text.slice(match[0].length);
  const frontmatter = kept.join('\n').trim();
  return { schema, text: frontmatter ? `---\n${frontmatter}\n---\n${rest}` : rest, declared };
}

/** The journal day: before dayStartsAt ("HH:mm"), it is still the previous day. */
function journalDay(now, dayStartsAt) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(dayStartsAt || '00:00').trim());
  const minutes = m ? Number(m[1]) * 60 + Number(m[2]) : 0;
  const shifted = new Date(now.getTime() - minutes * 60000);
  return new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate());
}

function addDays(day, n) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
}

/** Lowercase ASCII words joined by hyphens, at most `max` characters, cut at a word. */
function slugify(title, max = SLUG_MAX) {
  let s = String(title || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > max) {
    s = s.slice(0, max);
    const cut = s.lastIndexOf('-');
    if (cut > max / 2) s = s.slice(0, cut);
    s = s.replace(/-+$/, '');
  }
  return s;
}

/** The entry's file name from the template's filename pattern: moment tokens, {{slug}}, {{title}}. */
function entryName(pattern, day, vars, format) {
  const literal = (v) => '[' + String(v || '').replace(/[[\]]/g, '') + ']';
  const safeTitle = String(vars.title || '').replace(/[\\/:*?"<>|]/g, '').trim();
  const withVars = String(pattern || DEFAULT_SCHEMA.filename)
    .replace(/\{\{\s*slug\s*\}\}/gi, literal(vars.slug))
    .replace(/\{\{\s*title\s*\}\}/gi, literal(safeTitle));
  return format(day, withVars);
}

/**
 * The entry's subfolder, from the template's `subfolder` pattern. Its placeholders are
 * {{date:FMT}} and the days of the entry's Monday-to-Sunday week: {{monday:FMT}}, {{sunday:FMT}}
 * and {{thursday:FMT}}. The Thursday names the month a week straddling two months belongs to:
 * the month with most of its days. `|upper` or `|lower` after a format changes the case.
 * No pattern means no subfolder, and the result never leaves the type's folder.
 */
function entryFolder(pattern, day, format) {
  const p = String(pattern || '').trim();
  if (!p) return '';
  const monday = addDays(day, -((day.getDay() + 6) % 7));
  const days = { date: day, monday, thursday: addDays(monday, 3), sunday: addDays(monday, 6) };
  const filled = p.replace(
    /\{\{\s*(date|monday|thursday|sunday)\s*(?::([^}|]*))?(?:\|\s*(upper|lower)\s*)?\}\}/gi,
    (whole, name, fmt, kase) => {
      const v = format(days[name.toLowerCase()], (fmt && fmt.trim()) || 'YYYY-MM-DD');
      return !kase ? v : kase.toLowerCase() === 'upper' ? v.toUpperCase() : v.toLowerCase();
    },
  );
  return filled
    .split('/')
    .map((s) => s.trim().replace(/[\\:*?"<>|]/g, ''))
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/');
}

/**
 * Every entry under a type's folder, by name (the file name without .md), to MAX_DEPTH folders
 * down. Dot folders are skipped. A folder's files come before its subfolders, each in name order,
 * so a name found twice keeps its shallowest copy. list(dir) gives [{ name, dir }].
 */
function indexEntries(root, list, maxDepth = MAX_DEPTH) {
  const index = new Map();
  const walk = (dir, depth) => {
    let items;
    try {
      items = list(dir);
    } catch (e) {
      return;
    }
    items = items.filter((i) => !i.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const i of items) {
      if (i.dir || !i.name.endsWith('.md')) continue;
      const name = i.name.slice(0, -3);
      if (!index.has(name)) index.set(name, path.join(dir, i.name));
    }
    if (depth >= maxDepth) return;
    for (const i of items) if (i.dir) walk(path.join(dir, i.name), depth + 1);
  };
  walk(root, 0);
  return index;
}

/** The latest entry before `today`, among names shaped like it (digits in the same places). */
function previousEntry(names, today) {
  const shape = (s) => s.replace(/\d/g, '0');
  return names
    .filter((n) => n < today && n.length === today.length && shape(n) === shape(today))
    .sort()
    .pop() || null;
}

/** Unchecked tasks, with their indented lines, from the section named `heading`. */
function carry(markdown, heading) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const want = heading.trim().toLowerCase();
  let level = 0;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (!h) continue;
    if (start >= 0 && h[1].length <= level) {
      return pick(lines.slice(start, i));
    }
    if (start < 0 && h[2].trim().toLowerCase() === want) {
      level = h[1].length;
      start = i + 1;
    }
  }
  return start >= 0 ? pick(lines.slice(start)) : '';
}

function pick(section) {
  const out = [];
  for (let i = 0; i < section.length; i++) {
    const task = /^(\s*)[-*+] \[ \] /.exec(section[i]);
    if (!task) continue;
    const indent = task[1].length;
    out.push(section[i]);
    while (i + 1 < section.length) {
      const next = section[i + 1];
      const nextIndent = /^(\s*)/.exec(next)[1].length;
      if (next.trim() === '' || nextIndent <= indent) break;
      out.push(next);
      i++;
    }
  }
  return out.join('\n');
}

/**
 * Fill a template's placeholders. ctx: { day, now, previous, previousText, title, slug, format(date, pattern) }.
 * An unknown placeholder is left as written. A line holding only placeholders that come
 * out empty (nothing to carry, no previous entry) is dropped, so it leaves no blank line.
 */
function render(text, ctx) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const filled = tidy(fill(lines[i], ctx));
    const dropped = /^\s*(\{\{[^}]*\}\}\s*)+$/.test(lines[i]) && filled.trim() === '';
    if (!dropped) {
      out.push(filled);
    } else if (out.length && out[out.length - 1].trim() === '' && i + 1 < lines.length && lines[i + 1].trim() === '') {
      i++; // the dropped line was between two blank lines: keep only one of them
    }
  }
  return out.join('\n');
}

// A placeholder that comes out empty, marked until tidy() removes it with its separator.
const EMPTY = '\u0000';

/**
 * Remove empty placeholders. An empty one beside a separator (· • – —) takes the separator
 * with it, so "{{previous}} · [[OPEN-ITEMS]]" with no previous entry leaves no stray " · ".
 */
function tidy(line) {
  return line
    .replace(/\u0000[ \t]*[·•–—][ \t]*/g, '')
    .replace(/[ \t]*[·•–—][ \t]*\u0000/g, '')
    .replace(/\u0000/g, '');
}

function fill(text, ctx) {
  return text.replace(/\{\{\s*([a-z-]+)(?::([^}]*))?\s*\}\}/gi, (whole, name, arg) => {
    const value = placeholder(whole, name, arg, ctx);
    return value === '' ? EMPTY : value;
  });
}

function placeholder(whole, name, arg, ctx) {
  const pattern = arg && arg.trim();
  switch (name.toLowerCase()) {
    case 'date':
      return ctx.format(ctx.day, pattern || 'YYYY-MM-DD');
    case 'time':
      return ctx.format(ctx.now, pattern || 'HH:mm');
    case 'yesterday':
      return ctx.format(addDays(ctx.day, -1), pattern || 'YYYY-MM-DD');
    case 'tomorrow':
      return ctx.format(addDays(ctx.day, 1), pattern || 'YYYY-MM-DD');
    case 'previous':
      return ctx.previous ? `[[${ctx.previous}]]` : '';
    case 'carry':
      return pattern ? carry(ctx.previousText, pattern) : whole;
    case 'title':
      return ctx.title === undefined ? whole : ctx.title;
    case 'slug':
      return ctx.slug === undefined ? whole : ctx.slug;
    default:
      return whole;
  }
}

/**
 * Build an entry: its file name and, when it must be created, its content.
 * vars: { title, slug } for a template that asks for a title (`prompt: title`).
 * dayOffset: 1 builds the next day's entry (its previous entry is today's).
 * shared: settings to use in place of the template's own. Every template a type offers makes the
 * same entry (one name, one folder, one day), so a choice can never make a second one for a day.
 */
function entryFor(templateRaw, now, names, readEntry, format, vars = {}, dayOffset = 0, shared = null) {
  const parsed = parseTemplate(templateRaw);
  const schema = shared || parsed.schema;
  const { text } = parsed;
  const day = addDays(journalDay(now, schema.dayStartsAt), dayOffset);
  const name = entryName(schema.filename, day, vars, format);
  const previous = previousEntry(names, name);
  const previousText = previous ? readEntry(previous) : '';
  const folder = entryFolder(schema.subfolder, day, format);
  return { name, day, folder, schema, content: render(text, { day, now, previous, previousText, title: vars.title, slug: vars.slug, format }) };
}

/**
 * When today's entry already exists, a type with one entry a day offers the next day's
 * (for the end of the day, or past midnight). A type that asks for a title makes a new
 * entry each time, so it never asks.
 */
function offersNextDay(schema, todayExists) {
  return Boolean(todayExists) && schema.prompt !== 'title';
}

/** Settings from data.json, including the 1.1 shape (one journalFolder and template). */
function normalizeSettings(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  let journals = Array.isArray(data.journals) ? data.journals : null;
  if (!journals && (data.journalFolder || data.template)) {
    journals = [Object.assign({}, DEFAULT_SETTINGS.journals[0], {
      folder: data.journalFolder || DEFAULT_SETTINGS.journals[0].folder,
      template: data.template || DEFAULT_SETTINGS.journals[0].template,
    })];
  }
  journals = (journals || DEFAULT_SETTINGS.journals)
    .filter((j) => j && typeof j.id === 'string' && /^[a-z0-9-]+$/.test(j.id) && j.folder && j.template)
    .map((j) => Object.assign({}, j));
  const out = Object.assign({}, data, { journals });
  delete out.journalFolder; // 1.1's keys: now the daily type's folder and template
  delete out.template;
  return out;
}

/** The first of a type's template paths that can be used. */
function pickTemplate(template, exists) {
  const candidates = Array.isArray(template) ? template : [template];
  return candidates.find((p) => p && exists(p)) || null;
}

/**
 * The templates a new entry can be made from, in the order they're shown: [{ path, raw, label }].
 * `paths` are files or folders. A folder gives its Markdown files that have a `journal-template:`
 * block, in name order, so a README there is never offered. The default comes first unless the
 * list names it. Missing and unreadable ones are left out. The label is the template's `name:`,
 * else its file name; a label used twice gets its file name too, and as many of its folders as
 * it takes to tell it apart.
 */
function templateChoices(paths, defaultPath, io) {
  const choices = new Map();
  const add = (file, needsBlock) => {
    if (choices.has(file)) return;
    let raw;
    try {
      raw = io.read(file);
    } catch (e) {
      return;
    }
    const { schema, declared } = parseTemplate(raw);
    if (needsBlock && !declared) return;
    choices.set(file, { path: file, raw, label: schema.name.trim() || path.basename(file, '.md') });
  };
  if (defaultPath && !paths.includes(defaultPath)) add(defaultPath, false);
  for (const p of paths) {
    if (io.isFile(p)) add(p, false);
    else if (io.isFolder(p)) {
      let names = [];
      try {
        names = io.list(p);
      } catch (e) {
        // a folder that can't be read offers nothing
      }
      for (const n of names.filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort()) add(path.join(p, n), true);
    }
  }
  const list = [...choices.values()];
  const tail = (c, n) => c.path.replace(/\.md$/, '').split('/').slice(-n).join('/');
  return list.map((c) => {
    const others = list.filter((o) => o !== c && o.label === c.label);
    if (!others.length) return c;
    let n = 1;
    while (n < c.path.split('/').length && others.some((o) => tail(o, n) === tail(c, n))) n++;
    return Object.assign({}, c, { label: `${c.label} (${tail(c, n)})` });
  });
}

/** He chooses only when there's a choice, and the type's `chooser: false` turns it off. */
function needsChooser(type, choices) {
  return choices.length > 1 && type.chooser !== false;
}

/** Command ids: the daily type keeps 1.1's, so its hotkey keeps working. */
function commandIds(type) {
  return type.id === 'daily'
    ? { open: 'open-today', template: 'open-template' }
    : { open: `open-${type.id}`, template: `open-${type.id}-template` };
}

// ---------------------------------------------------------------------------
// The plugin.
// ---------------------------------------------------------------------------

/** A setting's path as a full path: ~ is the home folder, and a relative path is inside the vault. */
function resolvePath(p, vaultBase, home) {
  const s = String(p || '').trim();
  if (s === '~' || s.startsWith('~/')) return path.resolve(path.join(home, s.slice(1)));
  if (path.isAbsolute(s)) return path.resolve(s);
  return path.resolve(vaultBase || home, s);
}

/** A file's text, or null when it's missing, unreadable or not a file. */
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    return null;
  }
}

function insideFolder(base, target) {
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function registeredVaults() {
  try {
    const file = path.join(os.homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json');
    const vaults = JSON.parse(fs.readFileSync(file, 'utf8')).vaults || {};
    return Object.entries(vaults)
      .filter(([, v]) => v && typeof v.path === 'string')
      .map(([id, v]) => ({ id, path: path.resolve(v.path), open: v.open === true }));
  } catch (e) {
    return [];
  }
}

/** Asks for a title. Enter creates; Escape or an empty title creates nothing. */
class TitleModal extends obsidian.Modal {
  constructor(app, heading, done) {
    super(app);
    this.heading = heading;
    this.done = done;
    this.value = null;
  }

  onOpen() {
    this.titleEl.setText(this.heading);
    const input = this.contentEl.createEl('input', { type: 'text', attr: { placeholder: 'Title', 'aria-label': 'Title' } });
    input.addClass('daily-journal-title');
    input.style.width = '100%';
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.value = input.value.trim();
        this.close();
      }
    });
    window.setTimeout(() => input.focus(), 0);
  }

  onClose() {
    this.contentEl.empty();
    this.done(this.value || null);
  }
}

/**
 * After a window closes on Enter: stop that Enter's repeats, and a second press at once, from
 * reaching the note that opens, so holding Enter can't type into it. Until the key is let go and
 * for 400 ms, never longer than 2 s.
 */
function holdEnter(win) {
  const until = Date.now() + 400;
  let up = false;
  const stop = (e) => {
    if (e.key !== 'Enter') return;
    if (!up || e.repeat || Date.now() < until) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const release = (e) => {
    if (e.key !== 'Enter') return;
    up = true;
    later(done, Math.max(0, until - Date.now()));
  };
  const done = () => {
    win.removeEventListener('keydown', stop, true);
    win.removeEventListener('keyup', release, true);
  };
  const later = (fn, ms) => {
    const t = setTimeout(fn, ms);
    if (t && t.unref) t.unref();
  };
  win.addEventListener('keydown', stop, true);
  win.addEventListener('keyup', release, true);
  later(done, 2000);
}

/**
 * The tomorrow question, when today's entry is there: two buttons that name their day, today's
 * first. Enter and Escape open today's; tomorrow's takes a click, or Tab then Enter. His pick
 * (2026-11-26), after an Enter that meant "today" made tomorrow's, and an evening was written there.
 * days: { today, todayLong, tomorrow, exists }, the day names and whether tomorrow's entry is there.
 */
class DayModal extends obsidian.Modal {
  constructor(app, days, done) {
    super(app);
    this.days = days;
    this.done = done;
    this.value = false;
  }

  onOpen() {
    // Whether it closes on Enter, by its own handler or the browser's click on a focused button.
    this.keyWin = this.win || window;
    this.noteEnter = (e) => {
      if (e.key === 'Enter') this.enterDown = true;
    };
    this.keyWin.addEventListener('keydown', this.noteEnter, true);
    const { today, todayLong, tomorrow, exists } = this.days;
    this.titleEl.setText(`Today is ${todayLong}`);
    this.contentEl.createEl('p', { text: exists ? `${tomorrow}'s is there too. Open which?` : `Its entry is there. Open it, or start ${tomorrow}'s?` });
    const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
    const stay = row.createEl('button', { text: `Open ${today}'s`, cls: 'mod-cta' });
    const next = row.createEl('button', { text: `${exists ? 'Open' : 'Create'} ${tomorrow}'s` });
    stay.addEventListener('click', () => this.close());
    next.addEventListener('click', () => {
      this.value = true;
      this.close();
    });
    // Enter is today's unless tomorrow's own button has the focus: wherever else it is, or before
    // it's anywhere. Obsidian focuses the window's first control after this, so the focus waits a tick.
    this.scope.register([], 'Enter', (evt) => {
      this.enterDown = true;
      this.value = Boolean(evt && evt.target === next);
      this.close();
      return false;
    });
    window.setTimeout(() => stay.focus(), 0);
  }

  onClose() {
    this.keyWin.removeEventListener('keydown', this.noteEnter, true);
    this.contentEl.empty();
    if (this.enterDown) holdEnter(this.keyWin);
    this.done(this.value === true);
  }
}

/**
 * The template chooser: a list that filters as he types. Enter takes the highlighted one (the
 * first, to begin with); Escape or a click outside gives null. Obsidian closes the window before
 * it reports the choice, so a close waits a moment to see whether a choice follows.
 */
class TemplateModal extends obsidian.FuzzySuggestModal {
  constructor(app, choices, placeholder, done) {
    super(app);
    this.choices = choices;
    this.done = done;
    this.setPlaceholder(placeholder);
    this.setInstructions([{ command: '↑↓', purpose: 'to choose' }, { command: '↵', purpose: 'to use it' }, { command: 'esc', purpose: 'to make nothing' }]);
  }

  getItems() {
    return this.choices;
  }

  getItemText(choice) {
    return choice.label;
  }

  onChooseItem(choice) {
    this.done(choice);
  }

  // A held Enter's repeats, say from the tomorrow question it follows, choose nothing: only a fresh
  // press, or a click, does. Obsidian's keymap sees every key before any listener a plugin adds.
  selectSuggestion(value, evt) {
    if (evt && evt.repeat) return;
    super.selectSuggestion(value, evt);
  }

  onClose() {
    super.onClose();
    setTimeout(() => this.done(null), 0); // a promise settles once, so a choice made by now stands
  }
}

class DailyJournal extends obsidian.Plugin {
  async onload() {
    this.settings = normalizeSettings(await this.loadData());
    this.registered = new Set();
    this.ribbons = new Map();
    this.registerTypes();
    this.addSettingTab(new DailyJournalSettings(this.app, this));
    // Another vault's Daily Journal hands a file over here: obsidian://daily-journal?vault=<id>&file=<full path>
    this.registerObsidianProtocolHandler('daily-journal', (params) => {
      if (params.file) this.openFile(path.resolve(params.file));
    });
  }

  /** A command (and a ribbon icon, if it names one) for each journal type. Safe to call again. */
  registerTypes() {
    const wanted = new Set(this.settings.journals.map((t) => t.id));
    for (const id of [...this.registered]) {
      if (wanted.has(id)) continue;
      const ids = commandIds({ id });
      for (const c of [ids.open, ids.template]) {
        if (this.app.commands && this.app.commands.removeCommand) this.app.commands.removeCommand(`${this.manifest.id}:${c}`);
      }
      const ribbon = this.ribbons.get(id);
      if (ribbon) ribbon.remove();
      this.ribbons.delete(id);
      this.registered.delete(id);
    }
    for (const type of this.settings.journals) {
      if (this.registered.has(type.id)) continue;
      const ids = commandIds(type);
      const name = type.command || `Open ${type.id} journal`;
      this.addCommand({ id: ids.open, name, callback: () => this.openJournal(type.id) });
      this.addCommand({
        id: ids.template,
        name: type.id === 'daily' ? 'Open the journal template' : `Open the ${type.id} journal template`,
        callback: () => this.openTemplate(type.id),
      });
      if (type.icon) this.ribbons.set(type.id, this.addRibbonIcon(type.icon, name, () => this.openJournal(type.id)));
      this.registered.add(type.id);
    }
  }

  type(id) {
    return this.settings.journals.find((t) => t.id === id);
  }

  resolve(p) {
    const base = this.app.vault.adapter.getBasePath ? this.app.vault.adapter.getBasePath() : null;
    return resolvePath(p, base, os.homedir());
  }

  /** The type's default template: found is null when none of its paths can be read. */
  templatePath(type) {
    const list = (Array.isArray(type.template) ? type.template : [type.template]).map((p) => this.resolve(p));
    let raw = null;
    const found = pickTemplate(list, (p) => (raw = readText(p)) !== null);
    return { found, first: list[0], raw };
  }

  /** What a new entry of this type can be made from. Read when it's needed, never at start-up. */
  templateChoices(type, defaultPath) {
    const paths = [].concat(type.templates || []).filter(Boolean).map((p) => this.resolve(p));
    const is = (p, kind) => {
      try {
        return fs.statSync(p)[kind]();
      } catch (e) {
        return false;
      }
    };
    return templateChoices(paths, defaultPath, {
      isFile: (p) => is(p, 'isFile'),
      isFolder: (p) => is(p, 'isDirectory'),
      list: (p) => fs.readdirSync(p),
      read: (p) => fs.readFileSync(p, 'utf8'),
    });
  }

  async openToday() {
    return this.openJournal('daily');
  }

  async openTemplate(id) {
    const type = this.type(id);
    if (!type) return;
    const { found, first } = this.templatePath(type);
    await this.openFile(found || first);
  }

  askTitle(heading) {
    return new Promise((resolve) => new TitleModal(this.app, heading, resolve).open());
  }

  /** The template he picks, or null. */
  askTemplate(choices, placeholder) {
    return new Promise((resolve) => new TemplateModal(this.app, choices, placeholder, resolve).open());
  }

  /** Whether he picks tomorrow's entry over today's: true only by tomorrow's own button. */
  askTomorrow(days) {
    return new Promise((resolve) => new DayModal(this.app, days, resolve).open());
  }

  async openJournal(id) {
    const type = this.type(id);
    if (!type) return;
    const folder = this.resolve(type.folder);
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
      new obsidian.Notice(`Daily Journal: no folder at ${folder} for "${type.command || type.id}". Set it in Settings → Daily Journal.`);
      return;
    }
    const { found, first, raw: own } = this.templatePath(type);
    const choices = this.templateChoices(type, found);
    // The default template's settings name and place the entry whichever one he picks. If it's
    // gone, the first of the others stands in for it, and he's told what it was used for.
    const stand = found ? null : choices[0];
    const template = found ? own : stand ? stand.raw : FALLBACK_TEMPLATE;
    const asks = needsChooser(type, choices);
    const used = !stand ? 'a minimal one was used'
      : asks ? `the file name and folder came from "${stand.label}"`
        : `"${stand.label}" stood in for it`;
    const missing = found ? '' : `no template at ${first}, so ${used}.`;
    const shared = parseTemplate(template).schema;
    let vars = {};
    if (shared.prompt === 'title') {
      const title = await this.askTitle(type.command || `New ${type.id} journal`);
      if (!title) return; // Escape or an empty title: nothing is made
      vars = { title, slug: slugify(title) || 'untitled' };
    }
    const format = (date, pattern) => obsidian.moment(date).format(pattern);
    const now = new Date();
    // Entries anywhere under the folder (month and week folders too). One entry per day: an
    // existing one is opened where it is, and a new one goes where the template's subfolder says.
    const look = (dayOffset, raw = template) => {
      const index = indexEntries(folder, (dir) =>
        fs.readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, dir: d.isDirectory() })));
      const read = (name) => fs.readFileSync(index.get(name), 'utf8');
      const entry = entryFor(raw, now, [...index.keys()], read, format, vars, dayOffset, shared);
      const there = index.get(entry.name);
      return { entry, exists: Boolean(there), file: there || path.join(folder, entry.folder, entry.name + '.md') };
    };
    // An entry that exists opens. Otherwise he chooses its template, if there's a choice, and it's
    // made; the folder is read again after he chooses, since an entry may have been made meanwhile.
    const openOrMake = async (dayOffset) => {
      const there = look(dayOffset);
      if (there.exists) return this.openFile(there.file);
      let raw = template;
      if (asks) {
        const chosen = await this.askTemplate(choices, `Template for ${format(there.entry.day, 'dddd, MMMM D')}`);
        if (!chosen) return; // Escape: nothing is made
        raw = chosen.raw;
      }
      const made = look(dayOffset, raw);
      if (this.createEntry(made.file, made.entry.content, missing)) await this.openFile(made.file);
    };
    const today = look(0);
    if (!offersNextDay(shared, today.exists)) return openOrMake(0);
    const next = look(1);
    const tomorrow = await this.askTomorrow({
      today: format(today.entry.day, 'dddd'),
      todayLong: format(today.entry.day, 'dddd, MMMM D'),
      tomorrow: format(next.entry.day, 'dddd'),
      exists: next.exists,
    });
    if (tomorrow) return openOrMake(1);
    await this.openFile(today.file); // Enter, Escape or today's button: today's entry
  }

  /** Create an entry if it's missing, with what to say once it's made; never overwrite one. False if it could not be made. */
  createEntry(file, content, say) {
    if (fs.existsSync(file)) return true;
    try {
      this.writeEntry(file, content);
      if (say) new obsidian.Notice(`Daily Journal: ${say}`);
      return true;
    } catch (e) {
      if (e.code === 'EEXIST') return true;
      new obsidian.Notice(`Daily Journal: could not create ${file}: ${e.message}`);
      return false;
    }
  }

  writeEntry(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true }); // a new month or week folder
    fs.writeFileSync(file, content, { flag: 'wx' }); // 'wx': fails rather than overwrite
  }

  /** Open a file by its full path: in this vault if it lives here, otherwise in the vault that holds it. */
  async openFile(file) {
    const base = this.app.vault.adapter.getBasePath ? this.app.vault.adapter.getBasePath() : null;
    const rel = base ? insideFolder(path.resolve(base), file) : null;
    if (rel !== null) {
      const tfile = await this.waitForFile(rel);
      if (tfile) {
        const { workspace } = this.app;
        const open = workspace.getLeavesOfType('markdown').find((l) => l.view.file && l.view.file.path === rel);
        if (open) {
          workspace.setActiveLeaf(open, { focus: true });
          return;
        }
        const active = workspace.getMostRecentLeaf ? workspace.getMostRecentLeaf() : null;
        const empty = active && active.view && active.view.getViewType() === 'empty';
        await (empty ? active : workspace.getLeaf('tab')).openFile(tfile);
        return;
      }
    }
    const holder = registeredVaults()
      .map((v) => ({ id: v.id, rel: insideFolder(v.path, file), length: v.path.length, open: v.open }))
      .filter((v) => v.rel !== null && v.id !== this.app.appId)
      .sort((a, b) => b.length - a.length)[0];
    if (!holder) {
      new obsidian.Notice(`Daily Journal: ${file} isn't in any vault. Open its folder as a vault in Obsidian once.`);
      return;
    }
    const vault = encodeURIComponent(holder.id);
    // An open vault's own Daily Journal opens the file, so it reuses a tab already showing it.
    // A closed vault is opened by Obsidian itself, before any plugin there could answer.
    window.open(
      holder.open
        ? `obsidian://daily-journal?vault=${vault}&file=${encodeURIComponent(file)}`
        : `obsidian://open?vault=${vault}&file=${encodeURIComponent(holder.rel)}`,
    );
  }

  /** A file written straight to disk reaches the vault a moment later. */
  async waitForFile(rel) {
    for (let i = 0; i < 30; i++) {
      const f = this.app.vault.getAbstractFileByPath(rel);
      if (f instanceof obsidian.TFile) return f;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }

  async save() {
    await this.saveData(this.settings);
    this.registerTypes();
  }
}

class DailyJournalSettings extends obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('p', {
      text: 'Each journal type has a command, a folder and a template. A path is inside this vault (journal), '
        + 'or a full path (~/notes/journal) to share one journal across vaults. Several template paths, '
        + 'separated by " | ", are tried in order. Templates to choose from are files, or folders of them, '
        + 'for a new entry. Set hotkeys in Settings → Hotkeys.',
    });
    for (const type of this.plugin.settings.journals) {
      containerEl.createEl('h3', { text: type.command || type.id });
      const text = (name, value, set) =>
        new obsidian.Setting(containerEl).setName(name).addText((t) =>
          t.setValue(value).onChange(async (v) => {
            set(v.trim());
            await this.plugin.save();
          }),
        );
      text('Command', type.command || '', (v) => { type.command = v; });
      text('Folder', type.folder || '', (v) => { type.folder = v; });
      text('Template', [].concat(type.template).join(' | '), (v) => {
        const list = v.split('|').map((s) => s.trim()).filter(Boolean);
        type.template = list.length > 1 ? list : list[0] || '';
      });
      text('Templates to choose from', [].concat(type.templates || []).join(' | '), (v) => {
        const list = v.split('|').map((s) => s.trim()).filter(Boolean);
        if (list.length) type.templates = list;
        else delete type.templates;
      });
      new obsidian.Setting(containerEl)
        .setName('Ask which template')
        .setDesc('For a new entry, when there are two or more.')
        .addToggle((t) =>
          t.setValue(type.chooser !== false).onChange(async (v) => {
            if (v) delete type.chooser;
            else type.chooser = false;
            await this.plugin.save();
          }),
        );
      text('Ribbon icon', type.icon || '', (v) => { type.icon = v; });
      if (type.id !== 'daily') {
        new obsidian.Setting(containerEl).addButton((b) =>
          b.setButtonText('Remove this journal type').onClick(async () => {
            this.plugin.settings.journals = this.plugin.settings.journals.filter((t) => t !== type);
            await this.plugin.save();
            this.display();
          }),
        );
      }
    }
    let draft = '';
    new obsidian.Setting(containerEl)
      .setName('Add a journal type')
      .setDesc('Its name, such as "reading". It gets a folder and a template of the same name, which you can change.')
      .addText((t) => t.setPlaceholder('reading').onChange((v) => { draft = v; }))
      .addButton((b) =>
        b.setButtonText('Add').onClick(async () => {
          const id = slugify(draft, 30);
          if (!id || this.plugin.type(id)) return;
          this.plugin.settings.journals.push({
            id, command: `New ${draft.trim()} journal`, folder: id, template: `templates/${id}-journal.md`,
          });
          await this.plugin.save();
          this.display();
        }),
      );
  }
}

module.exports = DailyJournal;
module.exports.default = DailyJournal;
module.exports.schema = {
  parseTemplate, journalDay, previousEntry, carry, render, entryFor, offersNextDay, entryFolder, indexEntries, resolvePath,
  slugify, entryName, normalizeSettings, pickTemplate, commandIds, templateChoices, needsChooser,
};
module.exports.TemplateModal = TemplateModal;
module.exports.DayModal = DayModal;
