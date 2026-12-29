import test from 'node:test';
import assert from 'node:assert/strict';

import { validateVerifyReport } from './lib/review-loop.mjs';
import { buildReport, buildSteps, runSteps } from './lib/verify-steps.mjs';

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
