import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const OUTPUT_LIMIT = 4000;
const BLOCKER_LINES = 20;

export function buildSteps({ rust = false } = {}) {
  const steps = [
    { id: 'lint', args: ['pnpm', ['lint']], title: 'Lint' },
    { id: 'typecheck-web', args: ['pnpm', ['--filter', 'web', 'exec', 'tsc', '-b', '--noEmit']], title: 'Typecheck web' },
    { id: 'typecheck-desktop', args: ['pnpm', ['--filter', 'desktop', 'exec', 'tsc', '-b', '--noEmit']], title: 'Typecheck desktop' },
    { id: 'test-web', args: ['pnpm', ['test']], title: 'Test web' },
    { id: 'test-sidecar', args: ['pnpm', ['test:sidecar']], title: 'Test sidecar' },
    { id: 'test-scripts', args: ['pnpm', ['test:scripts']], title: 'Test scripts' },
    { id: 'build-web', args: ['pnpm', ['build']], title: 'Build web' },
    { id: 'build-desktop', args: ['pnpm', ['--filter', 'desktop', 'build']], title: 'Build desktop' },
    { id: 'version', args: ['node', ['scripts/check-versions.mjs']], title: 'Version consistency' },
    { id: 'harness', args: ['node', ['scripts/check-skills.mjs']], title: 'Harness gate' },
  ];
  if (rust) {
    steps.push(
      {
        id: 'rust-clippy',
        args: ['cargo', ['clippy', '--', '-D', 'warnings']],
        cwd: 'apps/desktop/src-tauri',
        title: 'Rust clippy',
      },
      {
        id: 'rust-test',
        args: ['cargo', ['test', '--locked']],
        cwd: 'apps/desktop/src-tauri',
        title: 'Rust test',
      },
    );
  }
  return steps;
}

function defaultRun(step) {
  const [command, args] = step.args;
  const start = Date.now();
  const result = spawnSync(command, args, {
    cwd: step.cwd,
    encoding: 'utf8',
    timeout: 600000,
    shell: process.platform === 'win32',
  });
  let output = [result.stdout, result.stderr]
    .filter((part) => typeof part === 'string')
    .join('');
  if (result.error) {
    output = `${output}\n${result.error.message}`.trim();
  }
  return {
    exitCode: result.status === null ? 1 : result.status,
    durationMs: Date.now() - start,
    output,
  };
}

export function runSteps(steps, { run = defaultRun, log = () => {}, baseCwd } = {}) {
  const results = [];
  for (const step of steps) {
    const effectiveStep = baseCwd
      ? { ...step, cwd: step.cwd ? join(baseCwd, step.cwd) : baseCwd }
      : step;
    const start = Date.now();
    const raw = run(effectiveStep, effectiveStep.cwd) || {};
    const durationMs = Number.isFinite(raw.durationMs) ? raw.durationMs : Date.now() - start;
    const exitCode = Number.isFinite(raw.exitCode)
      ? raw.exitCode
      : raw.status === 'pass' ? 0 : 1;
    const status = raw.status === 'pass' || raw.status === 'fail'
      ? raw.status
      : exitCode === 0 ? 'pass' : 'fail';
    const output = typeof raw.output === 'string' ? raw.output : String(raw.output ?? '');
    const result = {
      id: step.id,
      status,
      exitCode,
      durationMs,
      output: output.length > OUTPUT_LIMIT ? output.slice(-OUTPUT_LIMIT) : output,
    };
    results.push(result);
    log(`${status === 'pass' ? 'PASS' : 'FAIL'} ${result.id} ${result.durationMs}ms`);
  }
  return results;
}

function nonEmptyLines(output) {
  return String(output || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function buildReport({ slug, steps, results, now } = {}) {
  const timestamp = now === undefined || now === null ? new Date().toISOString() : now;
  const byId = new Map(results.map((result) => [result.id, result]));
  const stages = {};
  const blockers = [];

  for (const step of steps || []) {
    const result = byId.get(step.id);
    if (!result) {
      stages[step.id] = { status: 'skipped', exitCode: null, durationMs: 0, summary: '' };
      continue;
    }
    const lines = nonEmptyLines(result.output);
    stages[step.id] = {
      status: result.status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      summary: lines[lines.length - 1] || '',
    };
    if (result.status === 'fail') {
      blockers.push({
        severity: 'BLOCKER',
        stage: step.id,
        message: lines.slice(-BLOCKER_LINES).join('\n'),
      });
    }
  }
  for (const result of results) {
    if (!stages[result.id]) {
      const lines = nonEmptyLines(result.output);
      stages[result.id] = {
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        summary: lines[lines.length - 1] || '',
      };
      if (result.status === 'fail') {
        blockers.push({
          severity: 'BLOCKER',
          stage: result.id,
          message: lines.slice(-BLOCKER_LINES).join('\n'),
        });
      }
    }
  }

  return {
    schema: 'verify-report/v1',
    slug,
    timestamp,
    overall: results.some((result) => result.status === 'fail') ? 'fail' : 'pass',
    stages,
    blockers,
    recommendations: [],
  };
}
