import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseComment, renderComment, reviewFingerprints } from './lib/review-loop.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLI = join(REPO_ROOT, 'scripts', 'review-loop.mjs');
let root;

function runCli(args, envOverrides = {}) {
  return spawnCli([CLI, ...args], envOverrides);
}

function spawnCli(argv, envOverrides = {}) {
  return spawnSync(process.execPath, argv, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, DESKSPAWN_REVIEW_LOOP_ROOT: root, ...envOverrides },
  });
}

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return filePath;
}

function artifact(slug) {
  return join(root, '.agents', 'artifacts', `loop-${slug}.json`);
}

function init(slug, extra = []) {
  return runCli(['init', '--slug', slug, '--branch', `feat/${slug}`, '--pr', '300', ...extra]);
}

function issue(severity, description = 'Missing input validation on request body') {
  return { severity, file: 'src/a.ts', description };
}

function reviewReport(overall, issues = []) {
  return {
    overall,
    dimensions: {
      security: { status: issues.length > 0 ? 'fail' : 'pass', issues },
    },
  };
}

function verifyReport(overall) {
  return { overall, stages: { lint: { status: overall } } };
}

function recordJson(slug, kind, name, value) {
  const path = writeJson(join(root, `${name}.json`), value);
  const flag = kind === 'fix' ? '--log' : '--report';
  return runCli(['record', kind, '--slug', slug, flag, path]);
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'ds-loop-'));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

test('init creates state at phase verify and next reports action verify', () => {
  const res = init('basic');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'verify');
  const state = JSON.parse(readFileSync(artifact('basic'), 'utf8'));
  assert.equal(state.phase, 'verify');
  assert.equal(state.iteration, 0);
  assert.equal(state.schema, 'review-loop/v1');
  const next = runCli(['next', '--slug', 'basic', '--json']);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(JSON.parse(next.stdout).action, 'verify');
});

test('init twice fails with exit 2 and does not overwrite existing state', () => {
  assert.equal(init('twice').status, 0);
  const beforeBytes = readFileSync(artifact('twice'));
  const second = init('twice');
  assert.equal(second.status, 2);
  assert.match(second.stderr, /^ERROR: /);
  assert.match(second.stderr, /verify/);
  assert.deepEqual(readFileSync(artifact('twice')), beforeBytes);
});

test('verify pass moves to review and verify fail moves to fix', () => {
  assert.equal(init('verify-pass').status, 0);
  assert.equal(recordJson('verify-pass', 'verify', 'vp', verifyReport('pass')).stdout.trim(), 'review');

  assert.equal(init('verify-fail').status, 0);
  assert.equal(recordJson('verify-fail', 'verify', 'vf', verifyReport('fail')).stdout.trim(), 'fix');
});

test('changes_requested moves to fix and a review in phase fix leaves state untouched', () => {
  assert.equal(init('changes').status, 0);
  assert.equal(recordJson('changes', 'verify', 'ch-v', verifyReport('pass')).stdout.trim(), 'review');
  const res = recordJson('changes', 'review', 'ch-r', reviewReport('changes_requested', [issue('high')]));
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'fix');
  const state = JSON.parse(readFileSync(artifact('changes'), 'utf8'));
  assert.equal(state.iteration, 1);
  const bytesBefore = readFileSync(artifact('changes'));
  const bad = recordJson('changes', 'review', 'ch-r', reviewReport('changes_requested', [issue('high')]));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^ERROR: /);
  assert.deepEqual(readFileSync(artifact('changes')), bytesBefore);
});

test('approved report with a blocking medium issue is rejected as self-contradictory', () => {
  assert.equal(init('contradictory').status, 0);
  assert.equal(recordJson('contradictory', 'verify', 'co-v', verifyReport('pass')).stdout.trim(), 'review');
  const res = recordJson('contradictory', 'review', 'co-r', reviewReport('approved', [issue('medium')]));
  assert.equal(res.status, 2);
  assert.match(res.stderr, /self-contradictory/);
});

test('changes_requested with no blocking issues is rejected', () => {
  assert.equal(init('no-blocking').status, 0);
  assert.equal(recordJson('no-blocking', 'verify', 'nb-v', verifyReport('pass')).stdout.trim(), 'review');
  const res = recordJson('no-blocking', 'review', 'nb-r', reviewReport('changes_requested', [issue('low')]));
  assert.equal(res.status, 2);
  assert.match(res.stderr, /^ERROR: /);
});

test('approved report moves to merge', () => {
  assert.equal(init('approved').status, 0);
  assert.equal(recordJson('approved', 'verify', 'ap-v', verifyReport('pass')).stdout.trim(), 'review');
  const res = recordJson('approved', 'review', 'ap-r', reviewReport('approved', []));
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'merge');
});

test('record fix requires the matching iteration', () => {
  assert.equal(init('fix-log').status, 0);
  assert.equal(recordJson('fix-log', 'verify', 'fx-v', verifyReport('pass')).stdout.trim(), 'review');
  assert.equal(recordJson('fix-log', 'review', 'fx-r', reviewReport('changes_requested', [issue('high')])).stdout.trim(), 'fix');

  const bad = recordJson('fix-log', 'fix', 'fx-bad', { iteration: 2, fixes: [], unresolved: [] });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /fix log iteration 2 does not match state iteration 1/);

  const ok = recordJson('fix-log', 'fix', 'fx-ok', { iteration: 1, fixes: [], unresolved: [] });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), 'verify');
});

test('repeated fingerprint across stuckThreshold review iterations escalates as stuck-issue', () => {
  assert.equal(init('stuck', ['--max-iterations', '10', '--stuck-threshold', '5']).status, 0);
  const repeated = reviewReport('changes_requested', [issue('high')]);
  for (let i = 0; i < 5; i += 1) {
    assert.equal(recordJson('stuck', 'verify', 'st-v', verifyReport('pass')).stdout.trim(), 'review');
    const review = recordJson('stuck', 'review', 'st-r', repeated);
    assert.equal(review.status, 0, review.stderr);
    assert.equal(review.stdout.trim(), i === 4 ? 'escalated' : 'fix');
    if (i < 4) {
      assert.equal(
        recordJson('stuck', 'fix', 'st-f', { iteration: i + 1, fixes: [], unresolved: [] }).stdout.trim(),
        'verify',
      );
    }
  }
  const escalation = JSON.parse(readFileSync(join(root, '.agents', 'artifacts', 'escalation-stuck.json'), 'utf8'));
  assert.equal(escalation.reason, 'stuck-issue');
  assert.ok(escalation.stuck.length >= 1);
});

test('exceeding maxIterations escalates with reason iteration-limit', () => {
  assert.equal(init('limit', ['--max-iterations', '2', '--stuck-threshold', '10']).status, 0);
  for (let i = 0; i < 3; i += 1) {
    assert.equal(recordJson('limit', 'verify', 'lm-v', verifyReport('pass')).stdout.trim(), 'review');
    const review = recordJson('limit', 'review', 'lm-r', reviewReport('changes_requested', [issue('high', `Distinct problem ${i}`)]));
    assert.equal(review.status, 0, review.stderr);
    assert.equal(review.stdout.trim(), i === 2 ? 'escalated' : 'fix');
    if (i < 2) {
      assert.equal(
        recordJson('limit', 'fix', 'lm-f', { iteration: i + 1, fixes: [], unresolved: [] }).stdout.trim(),
        'verify',
      );
    }
  }
  const escalation = JSON.parse(readFileSync(join(root, '.agents', 'artifacts', 'escalation-limit.json'), 'utf8'));
  assert.equal(escalation.reason, 'iteration-limit');
});

test('comment-body starts with the marker and import-comment restores the exact state', () => {
  assert.equal(init('comment').status, 0);
  assert.equal(recordJson('comment', 'verify', 'cm-v', verifyReport('pass')).stdout.trim(), 'review');
  assert.equal(recordJson('comment', 'review', 'cm-r', reviewReport('approved', [])).stdout.trim(), 'merge');
  const before = runCli(['status', '--slug', 'comment', '--json']);
  const body = runCli(['comment-body', '--slug', 'comment']);
  assert.equal(body.status, 0, body.stderr);
  assert.ok(body.stdout.startsWith('<!-- deskspawn-review-loop:state -->'));

  const secondRoot = join(root, 'second-root');
  mkdirSync(secondRoot, { recursive: true });
  const commentFile = join(root, 'pr-comment.json');
  writeFileSync(commentFile, body.stdout, 'utf8');
  const imported = spawnCli([CLI, '--root', secondRoot, 'import-comment', '--slug', 'comment', '--file', commentFile], {
    DESKSPAWN_REVIEW_LOOP_ROOT: secondRoot,
  });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout.trim(), 'merge');
  const after = spawnCli([CLI, '--root', secondRoot, 'status', '--slug', 'comment', '--json'], {
    DESKSPAWN_REVIEW_LOOP_ROOT: secondRoot,
  });
  assert.equal(after.status, 0, after.stderr);
  assert.deepEqual(JSON.parse(after.stdout), JSON.parse(before.stdout));
});

test('reviewFingerprints is stable across case and whitespace changes and parseComment rejects plain text', () => {
  const first = reviewFingerprints(reviewReport('changes_requested', [issue('high', 'SQL   injection in query')]));
  const second = reviewFingerprints(reviewReport('changes_requested', [issue('high', '  sql injection   in query  ')]));
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.equal(first[0].fingerprint, second[0].fingerprint);
  assert.equal(parseComment('## Review loop\nNo state here'), null);
  const state = JSON.parse(readFileSync(artifact('comment'), 'utf8'));
  assert.deepEqual(parseComment(renderComment(state)), state);
});
