import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateVerifyReport } from './lib/review-loop.mjs';
import { buildReport, buildSteps, runSteps } from './lib/verify-steps.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const EXPECTED_IDS = [
  'lint',
  'typecheck-web',
  'typecheck-desktop',
  'test-web',
  'test-sidecar',
  'test-scripts',
  'build-web',
  'build-desktop',
  'version',
  'harness',
];

test('buildSteps returns the 10 expected ids in order and never references deskspawn-desktop', () => {
  const steps = buildSteps();
  assert.deepEqual(steps.map((step) => step.id), EXPECTED_IDS);
  assert.ok(!JSON.stringify(steps).includes('deskspawn-desktop'));
});

test('typecheck-desktop args target the desktop package with tsc -b --noEmit', () => {
  const step = buildSteps().find((item) => item.id === 'typecheck-desktop');
  assert.deepEqual(step.args, [
    'pnpm',
    ['--filter', 'desktop', 'exec', 'tsc', '-b', '--noEmit'],
  ]);
  assert.ok(step.args[1].includes('desktop'));
  assert.ok(step.args[1].includes('tsc'));
  assert.ok(step.args[1].includes('-b'));
  assert.ok(step.args[1].includes('--noEmit'));
});

test('buildSteps({ rust: true }) appends rust-clippy and rust-test from the Rust crate directory', () => {
  const steps = buildSteps({ rust: true });
  assert.deepEqual(steps.map((step) => step.id), [...EXPECTED_IDS, 'rust-clippy', 'rust-test']);
  assert.equal(steps[10].cwd, 'apps/desktop/src-tauri');
  assert.deepEqual(steps[10].args, ['cargo', ['clippy', '--', '-D', 'warnings']]);
  assert.equal(steps[11].cwd, 'apps/desktop/src-tauri');
  assert.deepEqual(steps[11].args, ['cargo', ['test', '--locked']]);
});

test('runSteps runs every step even after an early failure', () => {
  const steps = buildSteps().slice(0, 4);
  let calls = 0;
  const results = runSteps(steps, {
    run: (step) => {
      calls += 1;
      return {
        exitCode: calls === 1 ? 1 : 0,
        output: calls === 1 ? 'lint failed\nerror detail' : `${step.id} ok`,
      };
    },
  });
  assert.equal(calls, 4);
  assert.deepEqual(results.map((result) => result.status), ['fail', 'pass', 'pass', 'pass']);
  assert.equal(results[0].id, 'lint');
});

test('buildReport records one BLOCKER per failed stage and passes validateVerifyReport', () => {
  const steps = buildSteps().slice(0, 4);
  const results = runSteps(steps, {
    run: (step) => ({
      exitCode: step.id === 'lint' || step.id === 'test-web' ? 1 : 0,
      output: step.id === 'lint' ? 'lint error\nline two' : `${step.id} ok`,
    }),
  });
  const report = buildReport({ slug: 'demo', steps, results, now: '2026-12-29T00:00:00.000Z' });
  assert.equal(report.schema, 'verify-report/v1');
  assert.equal(report.slug, 'demo');
  assert.equal(report.overall, 'fail');
  assert.deepEqual(report.blockers.map((blocker) => blocker.stage), ['lint', 'test-web']);
  assert.ok(report.blockers.every((blocker) => blocker.severity === 'BLOCKER'));
  assert.deepEqual(validateVerifyReport(report), []);
});

test('buildReport with all-pass results has overall pass and empty blockers', () => {
  const steps = buildSteps();
  const results = steps.map((step) => ({
    id: step.id,
    status: 'pass',
    exitCode: 0,
    durationMs: 10,
    output: `${step.id} ok`,
  }));
  const report = buildReport({ slug: 'clean', steps, results });
  assert.equal(report.overall, 'pass');
  assert.deepEqual(report.blockers, []);
  assert.deepEqual(validateVerifyReport(report), []);
});

test('runSteps resolves baseCwd and joins step.cwd before calling the runner', () => {
  const steps = [
    { id: 'root-step', args: ['pnpm', ['lint']] },
    { id: 'nested-step', args: ['cargo', ['test']], cwd: 'apps/desktop/src-tauri' },
  ];
  const seen = [];
  runSteps(steps, {
    baseCwd: '/repo',
    run: (step, cwd) => {
      seen.push({ id: step.id, stepCwd: step.cwd, cwd });
      return { exitCode: 0, output: 'ok' };
    },
  });
  assert.deepEqual(seen, [
    { id: 'root-step', stepCwd: '/repo', cwd: '/repo' },
    {
      id: 'nested-step',
      stepCwd: join('/repo', 'apps/desktop/src-tauri'),
      cwd: join('/repo', 'apps/desktop/src-tauri'),
    },
  ]);
});

test('buildReport all-pass includes all base stages while subset runs fail validateVerifyReport', () => {
  const steps = buildSteps();
  const allResults = steps.map((step) => ({
    id: step.id,
    status: 'pass',
    exitCode: 0,
    durationMs: 10,
    output: `${step.id} ok`,
  }));
  const full = buildReport({ slug: 'full', steps, results: allResults });
  assert.equal(full.overall, 'pass');
  assert.deepEqual(Object.keys(full.stages), EXPECTED_IDS);
  assert.deepEqual(validateVerifyReport(full), []);

  const onlyIds = ['version', 'harness'];
  const subsetSteps = steps.filter((step) => onlyIds.includes(step.id));
  const subsetResults = subsetSteps.map((step) => ({
    id: step.id,
    status: 'pass',
    exitCode: 0,
    durationMs: 10,
    output: `${step.id} ok`,
  }));
  const subset = buildReport({ slug: 'subset', steps: subsetSteps, results: subsetResults });
  assert.equal(subset.overall, 'pass');
  const subsetErrors = validateVerifyReport(subset);
  assert.ok(subsetErrors.includes('stage "lint" is missing from the verify report'));

  const partial = buildReport({ slug: 'partial', steps, results: subsetResults });
  assert.equal(partial.overall, 'pass');
  assert.equal(partial.stages.lint.status, 'skipped');
  const partialErrors = validateVerifyReport(partial);
  assert.ok(partialErrors.includes('stage "lint" was skipped; a subset run cannot satisfy the verify gate'));
});

test('verify CLI rejects a path-traversal slug before running steps', () => {
  const cli = join(REPO_ROOT, 'scripts', 'verify.mjs');
  const bad = spawnSync(process.execPath, [cli, '--slug', '../x'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^ERROR: invalid slug "\.\.\/x"/);
});
