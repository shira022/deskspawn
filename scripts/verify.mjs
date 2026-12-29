import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertSlug } from './lib/review-loop.mjs';
import { buildReport, buildSteps, runSteps } from './lib/verify-steps.mjs';

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const VALUE_FLAGS = new Set(['--slug', '--out', '--only', '--skip', '--root']);
const BOOL_FLAGS = new Set(['--json', '--rust', '--list', '--help']);

class UsageError extends Error {}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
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
  return options;
}

function splitIds(value) {
  return value.split(',').map((id) => id.trim()).filter(Boolean);
}

function singleLine(message) {
  return String(message).replace(/[\r\n]+/g, ' ').trim();
}

function atomicWriteJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

const HELP = [
  'Usage: node scripts/verify.mjs [options]',
  '',
  'Options:',
  '  --slug S         Write .agents/artifacts/verify-report-<S>.json',
  '  --out <path>     Write the report to <path> instead',
  '  --json           Print the report JSON to stdout',
  '  --rust           Include rust-clippy and rust-test steps',
  '  --only id,id     Run only these step ids',
  '  --skip id        Skip these step ids',
  '  --list           Print the step ids as JSON and exit',
  '  --root <dir>     Override repository root',
  '  --help           Show this help',
].join('\n');

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  if (options.slug !== undefined) {
    const slugError = assertSlug(options.slug);
    if (slugError) {
      throw new UsageError(slugError);
    }
  }
  const root = resolve(options.root || process.env.DESKSPAWN_REVIEW_LOOP_ROOT || DEFAULT_ROOT);
  const rust = Boolean(options.rust);
  let steps = buildSteps({ rust });

  if (options.list) {
    console.log(JSON.stringify(steps.map((step) => step.id)));
    return 0;
  }
  const validIds = new Set(steps.map((step) => step.id));
  for (const token of ['only', 'skip']) {
    if (options[token]) {
      for (const id of splitIds(options[token])) {
        if (!validIds.has(id)) {
          throw new UsageError(`unknown step id "${id}"`);
        }
      }
    }
  }
  if (options.only) {
    const only = new Set(splitIds(options.only));
    steps = steps.filter((step) => only.has(step.id));
  }
  if (options.skip) {
    const skip = new Set(splitIds(options.skip));
    steps = steps.filter((step) => !skip.has(step.id));
  }
  if (!options.slug && !options.out) {
    throw new UsageError('--slug or --out is required');
  }
  const slug = options.slug || 'verify';
  const jsonMode = Boolean(options.json);
  const results = runSteps(steps, {
    baseCwd: root,
    log: (line) => {
      if (!jsonMode) {
        console.log(line);
      }
    },
  });
  const report = buildReport({ slug, steps, results });

  if (options.out) {
    atomicWriteJson(resolve(options.out), report);
  } else {
    atomicWriteJson(join(root, '.agents', 'artifacts', `verify-report-${slug}.json`), report);
  }

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const result of results) {
      if (result.status === 'fail') {
        const lines = String(result.output || '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-20);
        for (const line of lines) {
          console.log(line);
        }
      }
    }
    console.log(`overall: ${report.overall}`);
  }
  return report.overall === 'pass' ? 0 : 1;
}

let exitCode = 1;
try {
  exitCode = main(process.argv.slice(2));
} catch (error) {
  const code = error instanceof UsageError ? 2 : 1;
  process.stderr.write(`ERROR: ${singleLine(error?.message || error)}\n`);
  exitCode = code;
}
process.exit(exitCode);
