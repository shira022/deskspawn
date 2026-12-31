import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyFix,
  applyReview,
  applyVerify,
  assertSlug,
  extractCommentState,
  initState,
  nextAction,
  renderComment,
  validateState,
} from './lib/review-loop.mjs';

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const VALUE_FLAGS = new Set([
  '--root',
  '--slug',
  '--branch',
  '--pr',
  '--max-iterations',
  '--stuck-threshold',
  '--report',
  '--log',
  '--file',
  '--out',
  '--only',
  '--skip',
]);
const BOOL_FLAGS = new Set(['--json', '--rust', '--list', '--help']);

class UsageError extends Error {}

function parseArgs(argv) {
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    if (VALUE_FLAGS.has(token)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`missing value for ${token}`);
      }
      options[token.slice(2)] = value;
      i += 1;
      continue;
    }
    if (BOOL_FLAGS.has(token)) {
      options[token.slice(2)] = true;
      continue;
    }
    throw new UsageError(`unknown option "${token}"`);
  }
  return { options, positional };
}

function integerOption(options, key, defaultValue, fallback = null) {
  if (options[key] === undefined) {
    return fallback === null ? defaultValue : fallback;
  }
  const raw = options[key];
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`${key} must be a non-negative integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new UsageError(`${key} must be a safe integer`);
  }
  return value;
}

function required(options, key) {
  const value = options[key];
  if (value === undefined || value === '') {
    throw new UsageError(`--${key} is required`);
  }
  return value;
}

function getRoot(options) {
  return resolve(options.root || process.env.DESKSPAWN_REVIEW_LOOP_ROOT || DEFAULT_ROOT);
}

function artifactsDir(root) {
  return join(root, '.agents', 'artifacts');
}

function statePath(root, slug) {
  return join(artifactsDir(root), `loop-${slug}.json`);
}

function atomicWriteJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

function loadState(root, slug) {
  const file = statePath(root, slug);
  let state;
  try {
    state = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new UsageError(`no state found for slug "${slug}"`);
    }
    throw error;
  }
  const errors = validateState(state);
  if (errors.length > 0) {
    failErrors(errors);
  }
  return state;
}

function readJsonInput(inputPath, root) {
  const candidates = [resolve(inputPath), resolve(root, inputPath)];
  let lastError;
  for (const candidate of candidates) {
    try {
      return JSON.parse(readFileSync(candidate, 'utf8'));
    } catch (error) {
      lastError = error;
      if (error.code !== 'ENOENT') {
        throw new UsageError(`invalid JSON in "${inputPath}": ${error.message}`);
      }
    }
  }
  if (lastError && lastError.code === 'ENOENT') {
    throw new UsageError(`input file not found: "${inputPath}"`);
  }
  throw new UsageError(`invalid JSON in "${inputPath}"`);
}

function singleLine(message) {
  return String(message).replace(/[\r\n]+/g, ' ').trim();
}

function failErrors(errors) {
  throw new UsageError(errors.map(singleLine).join('; '));
}

const HELP = [
  'Usage: node scripts/review-loop.mjs <command> [options]',
  '',
  'Commands:',
  '  init --slug S --branch B --pr N [--max-iterations 5] [--stuck-threshold 5]',
  '  status --slug S [--json]',
  '  next --slug S [--json]',
  '  record verify --slug S --report <path>',
  '  record review --slug S --report <path>',
  '  record fix --slug S --log <path>',
  '  comment-body --slug S',
  '  import-comment --slug S --file <path>',
  '',
  'Options:',
  '  --root <dir>  Override repository root (env: DESKSPAWN_REVIEW_LOOP_ROOT)',
  '  --json        Print JSON output',
  '  --help        Show this help',
].join('\n');

function main(argv) {
  const { options, positional } = parseArgs(argv);
  if (options.help) {
    console.log(HELP);
    return;
  }
  const command = positional[0];
  if (!command) {
    throw new UsageError('missing command');
  }
  const slug = required(options, 'slug');
  const slugError = assertSlug(slug);
  if (slugError) {
    throw new UsageError(slugError);
  }
  const root = getRoot(options);

  if (command === 'init') {
    const slug = required(options, 'slug');
    const branch = required(options, 'branch').trim();
    if (branch === '') {
      throw new UsageError('branch must be a non-empty string');
    }
    const pr = integerOption(options, 'pr', 0);
    const maxIterations = integerOption(options, 'max-iterations', 5);
    const stuckThreshold = integerOption(options, 'stuck-threshold', 5);
    if (maxIterations < 1) {
      throw new UsageError('max-iterations must be >= 1');
    }
    if (stuckThreshold < 1) {
      throw new UsageError('stuck-threshold must be >= 1');
    }
    const file = statePath(root, slug);
    try {
      const existing = JSON.parse(readFileSync(file, 'utf8'));
      throw new UsageError(`state already exists for slug "${slug}" in phase "${existing.phase}"`);
    } catch (error) {
      if (error instanceof UsageError) {
        throw error;
      }
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
    const state = initState({ slug, branch, pr, maxIterations, stuckThreshold });
    const errors = validateState(state);
    if (errors.length > 0) {
      failErrors(errors);
    }
    atomicWriteJson(file, state);
    console.log(state.phase);
    return;
  }

  if (command === 'status') {
    const slug = required(options, 'slug');
    const state = loadState(root, slug);
    if (options.json) {
      console.log(JSON.stringify(state, null, 2));
    } else {
      console.log(`slug: ${state.slug}`);
      console.log(`branch: ${state.branch}`);
      console.log(`phase: ${state.phase}`);
      console.log(`iteration: ${state.iteration}/${state.maxIterations}`);
      console.log(`next: ${nextAction(state).action}`);
    }
    return;
  }

  if (command === 'next') {
    const slug = required(options, 'slug');
    const state = loadState(root, slug);
    const action = nextAction(state);
    if (options.json) {
      console.log(JSON.stringify(action, null, 2));
    } else {
      console.log(`action: ${action.action}`);
      console.log(`hint: ${action.hint}`);
      if (action.command) {
        console.log(`command: ${action.command}`);
      }
    }
    return;
  }

  if (command === 'record') {
    const kind = positional[1];
    const slug = required(options, 'slug');
    const state = loadState(root, slug);
    const file = statePath(root, slug);
    if (kind === 'verify') {
      const report = readJsonInput(required(options, 'report'), root);
      const result = applyVerify(state, report);
      if (result.errors.length > 0) {
        failErrors(result.errors);
      }
      atomicWriteJson(file, result.state);
      if (result.escalation) {
        atomicWriteJson(
          join(artifactsDir(root), `escalation-${slug}.json`),
          result.escalation,
        );
      }
      console.log(result.state.phase);
      return;
    }
    if (kind === 'review') {
      const report = readJsonInput(required(options, 'report'), root);
      const result = applyReview(state, report);
      if (result.errors.length > 0) {
        failErrors(result.errors);
      }
      atomicWriteJson(file, result.state);
      if (result.escalation) {
        atomicWriteJson(
          join(artifactsDir(root), `escalation-${slug}.json`),
          result.escalation,
        );
      }
      console.log(result.state.phase);
      return;
    }
    if (kind === 'fix') {
      const log = readJsonInput(required(options, 'log'), root);
      const result = applyFix(state, log);
      if (result.errors.length > 0) {
        failErrors(result.errors);
      }
      atomicWriteJson(file, result.state);
      console.log(result.state.phase);
      return;
    }
    throw new UsageError(`unknown record kind "${kind || ''}"`);
  }

  if (command === 'comment-body') {
    const slug = required(options, 'slug');
    const state = loadState(root, slug);
    process.stdout.write(renderComment(state));
    return;
  }

  if (command === 'import-comment') {
    const slug = required(options, 'slug');
    const filePath = required(options, 'file');
    const candidates = [resolve(filePath), resolve(root, filePath)];
    let text;
    for (const candidate of candidates) {
      try {
        text = readFileSync(candidate, 'utf8');
        break;
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      }
    }
    if (text === undefined) {
      throw new UsageError(`comment file not found: "${filePath}"`);
    }
    const state = extractCommentState(text);
    if (!state) {
      throw new UsageError('no valid review-loop state block found in comment');
    }
    const errors = validateState(state);
    if (errors.length > 0) {
      failErrors(errors);
    }
    if (state.slug !== slug) {
      throw new UsageError(`state slug "${state.slug}" does not match --slug "${slug}"`);
    }
    atomicWriteJson(statePath(root, slug), state);
    console.log(state.phase);
    return;
  }

  throw new UsageError(`unknown command "${command}"`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  const code = error instanceof UsageError ? 2 : 1;
  process.stderr.write(`ERROR: ${singleLine(error?.message || error)}\n`);
  process.exit(code);
}
