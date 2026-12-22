#!/usr/bin/env node
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const argv = process.argv.slice(2);
const audit = argv.includes('--audit');
const json = argv.includes('--json');

const failures = [];
const warnings = [];

function fail(rule, file, line, message) {
  failures.push({ rule, file, line, message });
}

function warn(rule, file, line, message) {
  warnings.push({ rule, file, line, message });
}

function rel(abs) {
  return relative(ROOT, abs).split(sep).join('/');
}

function isFile(abs) {
  try {
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

function isSymlink(abs) {
  try {
    return lstatSync(abs).isSymbolicLink();
  } catch {
    return false;
  }
}

function pathExists(abs) {
  try {
    lstatSync(abs);
    return true;
  } catch {
    return false;
  }
}

function readText(abs) {
  try {
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function listDir(abs) {
  try {
    return readdirSync(abs, { withFileTypes: true });
  } catch {
    return [];
  }
}

function lineCount(text) {
  if (!text) return 0;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

function unquote(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value;
}

function isStringScalar(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return true;
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return true;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return false;
  if (/^(?:true|false|null|~)$/i.test(value)) return false;
  return true;
}

const CJK = /[\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF]/;
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ADR_RE = /^\d{3}-[a-z0-9-]+\.md$/;
const LEARNING_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/;
const STATUS_RE = /^(?:proposed|accepted|superseded|deprecated)\b/i;
const ALLOWED_TOP_KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);
const SKILL_REF_RE = /\.agents\/skills\/([a-z0-9-]+)\/SKILL\.md/g;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'target', 'test-results', 'playwright-report', '.git']);

function parseFrontmatter(text, file) {
  const lines = text.split(/\r?\n/);
  if (lines[0] === undefined || lines[0].trim() !== '---') {
    fail('R1', file, 1, 'SKILL.md must start with a --- frontmatter delimiter');
    return null;
  }
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      close = i;
      break;
    }
  }
  if (close === -1) {
    fail('R1', file, 1, 'SKILL.md frontmatter has no closing --- delimiter');
    return null;
  }
  const top = new Map();
  const meta = new Map();
  let inMeta = false;
  let currentTop = null;
  for (let i = 1; i < close; i++) {
    const raw = lines[i];
    const line = i + 1;
    if (raw.trim() === '') continue;
    const match = raw.match(/^(\s*)([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!match) {
      const construct = /^\s*[-*+]\s+/.test(raw) ? 'list/array item' : 'expected a "key: value" line';
      fail('R1', file, line, `unsupported YAML construct: ${construct}`);
      continue;
    }
    const [, indent, key, rest] = match;
    const value = rest.trim();
    if (/^[\[{|>]/.test(value)) {
      const construct = value.startsWith('[') ? 'flow sequence'
        : value.startsWith('{') ? 'flow mapping' : 'multi-line scalar';
      fail('R1', file, line, `unsupported YAML construct: ${construct}`);
      continue;
    }
    if (indent.length > 0) {
      if (!inMeta) {
        fail('R1', file, line, `unsupported YAML construct: nested block under "${currentTop || 'unknown'}" (only metadata: supports nesting)`);
        continue;
      }
      meta.set(key, { value, line });
      continue;
    }
    inMeta = false;
    currentTop = key;
    if (key === 'metadata' && value === '') {
      inMeta = true;
      top.set(key, { value, line });
    } else {
      top.set(key, { value, line });
    }
  }
  return { top, meta };
}

function checkSkillFrontmatter(abs) {
  const file = rel(abs);
  const text = readText(abs);
  if (text === null) {
    fail('R1', file, 0, 'cannot read SKILL.md');
    return;
  }
  const parsed = parseFrontmatter(text, file);
  if (!parsed) return;
  const { top, meta } = parsed;
  const dir = basename(dirname(abs));
  for (const [key, entry] of top) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      fail('R1', file, entry.line, `unsupported frontmatter key "${key}"`);
    }
  }
  const name = top.get('name');
  if (!name) {
    fail('R1', file, 0, `missing "name" in frontmatter (expected "${dir}")`);
  } else {
    const value = unquote(name.value);
    if (value !== dir) fail('R1', file, name.line, `name "${value}" must equal directory name "${dir}"`);
    if (!NAME_RE.test(value)) fail('R1', file, name.line, `name "${value}" must match ^[a-z0-9]+(-[a-z0-9]+)*$`);
    if (value.length > 64) fail('R1', file, name.line, `name is ${value.length} chars (max 64)`);
  }
  const description = top.get('description');
  if (!description) {
    fail('R1', file, 0, 'missing "description" in frontmatter');
  } else {
    const value = unquote(description.value);
    if (value.trim() === '') fail('R1', file, description.line, 'description must not be empty');
    if (value.length > 1024) fail('R1', file, description.line, `description is ${value.length} chars (max 1024)`);
    if (CJK.test(value)) fail('R1', file, description.line, 'description must not contain CJK characters');
  }
  for (const [key, entry] of meta) {
    if (!isStringScalar(entry.value)) {
      fail('R1', file, entry.line, `metadata.${key} must be a string (bare scalar "${entry.value}" found)`);
    }
  }
}

function collectSkillFiles() {
  const skillsDir = join(ROOT, '.agents/skills');
  const result = [];
  for (const entry of listDir(skillsDir)) {
    const candidate = join(skillsDir, entry.name, 'SKILL.md');
    if (isFile(candidate)) result.push(candidate);
  }
  return result.sort();
}

function checkSkillSize(abs) {
  const file = rel(abs);
  const text = readText(abs);
  if (text === null) return;
  const count = lineCount(text);
  if (count > 500) fail('R2', file, 501, `SKILL.md has ${count} lines (max 500)`);
}

function checkSkillIndex() {
  const file = 'AGENTS.md';
  const text = readText(join(ROOT, file));
  if (text === null) {
    fail('R3', file, 0, 'AGENTS.md is missing');
    return;
  }
  const count = lineCount(text);
  if (count > 120) fail('R3', file, 121, `AGENTS.md has ${count} lines (max 120)`);

  const dirs = new Set();
  for (const entry of listDir(join(ROOT, '.agents/skills'))) {
    if (entry.isDirectory()) dirs.add(entry.name);
  }
  for (const name of [...dirs].sort()) {
    if (!text.includes(`.agents/skills/${name}/SKILL.md`)) {
      fail('R3', file, 0, `skill "${name}" is not indexed (missing .agents/skills/${name}/SKILL.md)`);
    }
  }
  for (const match of text.matchAll(SKILL_REF_RE)) {
    const name = match[1];
    const line = text.slice(0, match.index).split('\n').length;
    if (!dirs.has(name)) {
      fail('R3', file, line, `AGENTS.md references missing skill "${name}" (.agents/skills/${name}/SKILL.md)`);
    }
  }
}

function checkAdrs() {
  const adrDir = join(ROOT, 'docs/adr');
  const readmeAbs = join(adrDir, 'README.md');
  const entries = listDir(adrDir).filter((entry) => entry.isFile());
  if (entries.length === 0) {
    fail('R4', 'docs/adr', 0, 'docs/adr/ directory is missing or empty');
    return;
  }
  const readme = readText(readmeAbs);
  if (readme === null) {
    fail('R4', 'docs/adr/README.md', 0, 'docs/adr/README.md is missing');
  }
  for (const entry of entries) {
    const name = entry.name;
    if (name === 'README.md' || name === '_template.md') continue;
    const file = rel(join(adrDir, name));
    if (!ADR_RE.test(name)) {
      fail('R4', file, 0, `ADR filename must match NNN-kebab-title.md (got "${name}")`);
    }
    if (readme !== null) {
      const needle = `](./${name})`;
      const hits = readme.split(needle).length - 1;
      if (hits === 0) {
        fail('R4', 'docs/adr/README.md', 0, `ADR "${name}" is not linked from the index (expected ${needle})`);
      } else if (hits > 1) {
        const line = readme.indexOf(needle);
        fail('R4', 'docs/adr/README.md', readme.slice(0, line).split('\n').length, `ADR "${name}" is linked ${hits} times (expected exactly once)`);
      }
    }
    const body = readText(join(adrDir, name));
    if (body === null) {
      fail('R4', file, 0, 'cannot read ADR file');
      continue;
    }
    const lines = body.split(/\r?\n/);
    const heading = lines.findIndex((line) => /^##\s+Status\s*$/i.test(line.trim()));
    if (heading === -1) {
      fail('R4', file, 0, 'ADR has no "## Status" heading');
      continue;
    }
    let status = '';
    for (let i = heading + 1; i < lines.length && !/^##\s/.test(lines[i].trim()); i++) {
      if (lines[i].trim() === '') continue;
      status = lines[i].trim().replace(/^[-*]\s*/, '').replace(/^\*\*|\*\*$/g, '').trim();
      break;
    }
    if (!STATUS_RE.test(status)) {
      fail('R4', file, heading + 1, '## Status must be followed by proposed, accepted, superseded or deprecated');
    }
  }
  if (readme === null) return;
  const readmeLines = readme.split(/\r?\n/);
  for (let i = 0; i < readmeLines.length; i++) {
    const line = readmeLines[i];
    if (!line.trimStart().startsWith('|')) continue;
    for (const link of line.matchAll(/\]\(([^)]+)\)/g)) {
      const target = link[1].trim();
      if (target === '' || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      if (!target.toLowerCase().endsWith('.md')) continue;
      const resolved = resolve(adrDir, target);
      if (!isFile(resolved)) {
        fail('R4', 'docs/adr/README.md', i + 1, `index row link target "${target}" does not exist`);
      }
    }
  }
}

function checkNoClientFiles() {
  const forbidden = [
    'CLAUDE.md',
    '.claude',
    '.cursor',
    '.codex',
    'GEMINI.md',
    '.windsurfrules',
    '.github/copilot-instructions.md',
    '.github/instructions',
    '.agents/AGENTS.md',
  ];
  for (const name of forbidden) {
    if (pathExists(join(ROOT, name))) {
      fail('R5', name, 0, 'client-specific file or directory must not exist');
    }
  }
  function walk(abs) {
    for (const entry of listDir(abs)) {
      const child = join(abs, entry.name);
      if (isSymlink(child)) {
        fail('R5', rel(child), 0, 'symlink under .agents/skills/ is not allowed');
        continue;
      }
      if (entry.isDirectory()) walk(child);
    }
  }
  walk(join(ROOT, '.agents/skills'));
}

function checkLearnings() {
  const dir = join(ROOT, 'learnings');
  for (const entry of listDir(dir)) {
    if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name === 'README.md') continue;
    const file = rel(join(dir, entry.name));
    if (!LEARNING_RE.test(entry.name)) {
      fail('R6', file, 0, 'learning filename must match YYYY-MM-DD-kebab-topic.md');
    }
    const text = readText(join(dir, entry.name));
    if (text === null) continue;
    const count = lineCount(text);
    if (count > 120) fail('R6', file, 121, `learning has ${count} lines (max 120)`);
  }
}

function walkMarkdown(abs, set) {
  for (const entry of listDir(abs)) {
    const child = join(abs, entry.name);
    if (SKIP_DIRS.has(entry.name)) continue;
    if (isSymlink(child)) continue;
    if (entry.isDirectory()) {
      walkMarkdown(child, set);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      set.add(child);
    }
  }
}

function collectMarkdownFiles() {
  const set = new Set();
  for (const name of ['AGENTS.md', 'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md']) {
    const abs = join(ROOT, name);
    if (isFile(abs) && !isSymlink(abs)) set.add(abs);
  }
  for (const dir of ['docs', '.agents/skills', 'learnings', '.github', '.github/ISSUE_TEMPLATE']) {
    walkMarkdown(join(ROOT, dir), set);
  }
  return [...set].sort();
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const WIN_PATH_RE = /\b[A-Z]:\\Users\\([^\s`"')},;]+)/g;
const HOME_PATH_RE = /\/home\/([A-Za-z0-9._-]+)\//g;
const USER_PATH_RE = /\/Users\/([A-Za-z0-9._-]+)\//g;
const KEY_RES = [
  /sk-(?:proj|ant|test)-[A-Za-z0-9_-]{16,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
];

function allowedEmail(email) {
  const lower = email.toLowerCase();
  if (lower === 'noreply@github.com') return true;
  const domain = lower.slice(lower.lastIndexOf('@') + 1);
  return /^(?:example\.(?:com|org|net|edu|test|local|invalid)|[a-z0-9-]+\.example\.(?:com|org|net|edu|test|local|invalid))$/.test(domain);
}

function isRealPath(line, match, index) {
  const before = index > 0 ? line[index - 1] : '';
  return !/[A-Za-z0-9_]/.test(before);
}

function checkMarkdown(files) {
  for (const abs of files) {
    const file = rel(abs);
    let buffer;
    try {
      buffer = readFileSync(abs);
    } catch {
      continue;
    }
    if (buffer.includes(0)) continue;
    const text = buffer.toString('utf8');
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = i + 1;
      if (file !== '.agents/skills/add-language/SKILL.md' && CJK.test(line)) {
        fail('R7', file, lineNo, 'CJK character found (English-only content)');
      }
      const emails = [...line.matchAll(EMAIL_RE)].map((m) => m[0]).filter((email) => !allowedEmail(email));
      if (emails.length > 0) {
        fail('R8', file, lineNo, `possible email address: ${emails[0]}`);
      }
      const paths = [];
      for (const match of line.matchAll(WIN_PATH_RE)) {
        if (!match[1].startsWith('<')) paths.push(match[0]);
      }
      for (const re of [HOME_PATH_RE, USER_PATH_RE]) {
        for (const match of line.matchAll(re)) {
          if (isRealPath(line, match[0], match.index)) paths.push(match[0]);
        }
      }
      if (paths.length > 0) {
        fail('R8', file, lineNo, `absolute user path found: ${paths[0]}`);
      }
      const keys = [];
      for (const re of KEY_RES) {
        for (const match of line.matchAll(re)) keys.push(match[0]);
      }
      if (keys.length > 0) {
        fail('R8', file, lineNo, `possible secret key found: ${keys[0]}`);
      }
    }
  }
}

function checkAudit() {
  const dir = join(ROOT, 'learnings');
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  for (const entry of listDir(dir)) {
    if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name === 'README.md') continue;
    const abs = join(dir, entry.name);
    const file = rel(abs);
    const text = readText(abs);
    if (text === null) continue;
    const fromName = entry.name.match(/^(\d{4}-\d{2}-\d{2})-/);
    const fromBody = text.match(/\*\*Date\*\*:\s*(\d{4}-\d{2}-\d{2})/);
    const raw = fromName ? fromName[1] : fromBody ? fromBody[1] : null;
    if (!raw) continue;
    const date = new Date(`${raw}T00:00:00Z`);
    if (Number.isNaN(date.getTime())) continue;
    if ((now - date.getTime()) / day <= 90) continue;
    const lines = text.split(/\r?\n/);
    const promoted = lines.findIndex((line) => /\*\*Promoted to\*\*|Promoted to:/i.test(line));
    if (promoted === -1) {
      warn('AUDIT', file, 0, 'learning is older than 90 days and has no "Promoted to" line');
      continue;
    }
    const value = lines[promoted].replace(/^.*?:\s*/, '').replace(/`/g, '').trim();
    if (/^no\s*(?:—|–|-)\s*one[-\s]?off$/i.test(value)) {
      warn('AUDIT', file, promoted + 1, 'learning is older than 90 days and still says "no — one-off"');
    }
  }
}

const skillFiles = collectSkillFiles();
for (const abs of skillFiles) checkSkillFrontmatter(abs);
for (const abs of skillFiles) checkSkillSize(abs);
checkSkillIndex();
checkAdrs();
checkNoClientFiles();
checkLearnings();
const markdownFiles = collectMarkdownFiles();
checkMarkdown(markdownFiles);
if (audit) checkAudit();

if (json) {
  console.log(JSON.stringify({ ok: failures.length === 0, failures, warnings }));
} else {
  const order = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'AUDIT'];
  function render(items, level) {
    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.rule)) groups.set(item.rule, []);
      groups.get(item.rule).push(item);
    }
    const rules = [...groups.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return rules.map((rule) => groups.get(rule)
      .map((item) => `${level} ${item.rule} ${item.file}:${item.line} — ${item.message}`)
      .join('\n')).join('\n\n');
  }
  const blocks = [];
  const renderedFailures = render(failures, 'FAIL');
  const renderedWarnings = render(warnings, 'WARN');
  if (renderedFailures) blocks.push(renderedFailures);
  if (renderedWarnings) blocks.push(renderedWarnings);
  blocks.push(`${failures.length} failures, ${warnings.length} warnings`);
  console.log(blocks.join('\n\n'));
}

process.exit(failures.length === 0 ? 0 : 1);
