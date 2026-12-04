#!/usr/bin/env node
/*
 * Checks that the templates a journal type's settings list are all there and ready to be chosen.
 *
 *   node check-templates.js [--settings FILE] [--base DIR] [--id PROPERTY] [--require TYPE]
 *
 * --settings  the plugin's settings (the kit's config/plugins/daily-journal.json by default).
 * --base      the folder a relative path is inside (the vault); needed only for relative paths.
 * --id        a frontmatter property every template must set, each to its own value.
 * --require   a journal type that must ask which template: no list, or one template, is a problem.
 *
 * It prints "pass: …" or one line per problem, with file names and settings only, never what a
 * template says. Exit: 0 pass, 1 problems, 2 it couldn't run. It writes nothing.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// main.js needs Obsidian's module only for its classes; the rules are pure functions.
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'obsidian') return { Plugin: class {}, PluginSettingTab: class {}, Modal: class {}, FuzzySuggestModal: class {} };
  return realLoad.call(this, request, ...rest);
};
const { parseTemplate, normalizeSettings, pickTemplate, resolvePath } = require('./main.js').schema;
Module._load = realLoad;

const SHARED = ['filename', 'subfolder', 'dayStartsAt', 'prompt']; // always the default template's
const DEFAULTS = parseTemplate('').schema;

function kind(p) {
  try {
    const s = fs.statSync(p);
    return s.isFile() ? 'file' : s.isDirectory() ? 'folder' : null;
  } catch (e) {
    return null;
  }
}

/** The value of a property in a template's own frontmatter, unquoted, or ''. */
function property(text, name) {
  const block = /^---\n([\s\S]*?)\n---/.exec(text);
  const line = block && block[1].split('\n').find((l) => l.startsWith(name + ':'));
  return line ? line.slice(name.length + 1).trim().replace(/^(["'])(.*)\1$/, '$2').trim() : '';
}

/** Every template a type offers, with its problems. */
function checkType(type, { base, id }) {
  const out = [];
  const templates = [];
  const full = (p) => resolvePath(p, base, os.homedir());
  for (const p of [].concat(type.templates).map(full)) {
    const is = kind(p);
    if (!is) out.push(`${p}: missing`);
    if (is === 'file') templates.push({ path: p, listed: true });
    if (is === 'folder') {
      let files = [];
      try {
        files = fs.readdirSync(p).filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort();
      } catch (e) {
        out.push(`${p}: unreadable`);
        continue;
      }
      // One with no block isn't a template. One that can't be read may be: it's reported below.
      const inside = files.map((f) => path.join(p, f)).filter((f) => kind(f) === 'file').filter((f) => {
        try {
          return parseTemplate(fs.readFileSync(f, 'utf8')).declared;
        } catch (e) {
          return true;
        }
      });
      if (!inside.length) out.push(`${p}: offers no template`);
      templates.push(...inside.map((f) => ({ path: f })));
    }
  }
  const defaultPath = pickTemplate([].concat(type.template).map(full), (p) => kind(p) === 'file');
  let shared = null;
  try {
    if (defaultPath) shared = parseTemplate(fs.readFileSync(defaultPath, 'utf8')).schema;
  } catch (e) {
    // reported below, with every other template that can't be read
  }
  if (!defaultPath) out.push(`${type.id}: no default template`);
  else if (!templates.some((x) => x.path === defaultPath)) templates.unshift({ path: defaultPath });

  const names = new Map();
  const ids = new Map();
  const seen = new Set();
  for (const { path: file } of templates) {
    if (seen.has(file)) continue;
    seen.add(file);
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      out.push(`${file}: unreadable`);
      continue;
    }
    const { schema, text, declared } = parseTemplate(raw);
    const name = schema.name.trim();
    if (!declared) out.push(`${file}: no journal-template: block`);
    else if (!name) out.push(`${file}: no name:`);
    else if (names.has(name)) out.push(`${file}: the same name: as ${names.get(name)} ("${name}")`);
    else names.set(name, file);
    for (const key of SHARED) {
      if (shared && schema[key] !== shared[key] && schema[key] !== DEFAULTS[key]) out.push(`${file}: ${key}: has no effect (the default template sets it)`);
    }
    if (!id) continue;
    const value = property(text, id);
    if (!value) out.push(`${file}: no "${id}:" property`);
    else if (ids.has(value)) out.push(`${file}: the same "${id}:" as ${ids.get(value)}`);
    else ids.set(value, file);
  }
  return { problems: out, count: seen.size };
}

const offering = (settings) => normalizeSettings(settings).journals.filter((t) => [].concat(t.templates || []).length);

/** Why a type that must ask which template wouldn't. */
function mustAsk(settings, id, options) {
  const type = normalizeSettings(settings).journals.find((t) => t.id === id);
  if (!type) return [`${id}: no such journal type`];
  if (type.chooser === false) return [`${id}: chooser: false, so it never asks`];
  if (![].concat(type.templates || []).length) return [`${id}: lists no templates to choose from`];
  return checkType(type, options).count > 1 ? [] : [`${id}: offers one template, so nothing to choose from`];
}

/** One line per problem, over every type that lists templates to choose from. */
function problems(settings, options = {}) {
  const required = options.require ? mustAsk(settings, options.require, options) : [];
  return offering(settings).flatMap((t) => checkType(t, options).problems).concat(required);
}

function main(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = /^--(settings|base|id|require)$/.exec(argv[i]);
    if (!name || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      console.error('usage: check-templates.js [--settings FILE] [--base DIR] [--id PROPERTY] [--require TYPE]');
      return 2;
    }
    options[name[1]] = argv[i + 1];
  }
  const file = options.settings || path.join(__dirname, '..', '..', 'config', 'plugins', 'daily-journal.json');
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`couldn't read the settings at ${file}: ${e.code || 'not JSON'}`);
    return 2;
  }
  const list = problems(settings, options);
  if (list.length) {
    console.log(list.join('\n'));
    return 1;
  }
  const types = offering(settings);
  console.log(types.length
    ? types.map((t) => `pass: ${checkType(t, options).count} templates in ${t.id}`).join('\n')
    : 'pass: no type lists templates to choose from');
  return 0;
}

module.exports = { problems };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
