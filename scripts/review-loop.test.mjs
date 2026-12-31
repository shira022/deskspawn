import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { initState, parseComment, renderComment, reviewFingerprints, validateState } from './lib/review-loop.mjs';
import { buildSteps } from './lib/verify-steps.mjs';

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
  const stages = {};
  for (const [index, step] of buildSteps().entries()) {
    stages[step.id] = { status: overall === 'fail' && index === 0 ? 'fail' : 'pass' };
  }
  return { overall, stages };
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

test('failed verify enters fix at iteration 1 and a matching fix returns to verify', () => {
  assert.equal(init('verify-fail-fix').status, 0);
  const failed = recordJson('verify-fail-fix', 'verify', 'vff-v', verifyReport('fail'));
  assert.equal(failed.status, 0, failed.stderr);
  assert.equal(failed.stdout.trim(), 'fix');
  let state = JSON.parse(readFileSync(artifact('verify-fail-fix'), 'utf8'));
  assert.equal(state.phase, 'fix');
  assert.equal(state.iteration, 1);

  const fixed = recordJson('verify-fail-fix', 'fix', 'vff-f', { iteration: 1, fixes: [], unresolved: [] });
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.equal(fixed.stdout.trim(), 'verify');
  state = JSON.parse(readFileSync(artifact('verify-fail-fix'), 'utf8'));
  assert.equal(state.phase, 'verify');
  assert.equal(state.iteration, 1);
});

test('record fix on a fix phase rejects a mismatched iteration and leaves state untouched', () => {
  assert.equal(init('fix-mismatch').status, 0);
  assert.equal(recordJson('fix-mismatch', 'verify', 'fm-v', verifyReport('fail')).stdout.trim(), 'fix');
  const bytesBefore = readFileSync(artifact('fix-mismatch'));

  const wrong = recordJson('fix-mismatch', 'fix', 'fm-bad', { iteration: 2, fixes: [], unresolved: [] });
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /fix log iteration 2 does not match state iteration 1/);
  assert.deepEqual(readFileSync(artifact('fix-mismatch')), bytesBefore);
});

test('repeated verify failures spend the budget and escalate with reason iteration-limit', () => {
  assert.equal(init('verify-limit', ['--max-iterations', '2', '--stuck-threshold', '10']).status, 0);
  for (let i = 1; i <= 3; i += 1) {
    const verify = recordJson('verify-limit', 'verify', 'vl-v', verifyReport('fail'));
    assert.equal(verify.status, 0, verify.stderr);
    assert.equal(verify.stdout.trim(), i === 3 ? 'escalated' : 'fix');
    const state = JSON.parse(readFileSync(artifact('verify-limit'), 'utf8'));
    assert.equal(state.iteration, i);
    if (i < 3) {
      const fixed = recordJson('verify-limit', 'fix', 'vl-f', { iteration: i, fixes: [], unresolved: [] });
      assert.equal(fixed.status, 0, fixed.stderr);
      assert.equal(fixed.stdout.trim(), 'verify');
    }
  }
  const escalation = JSON.parse(readFileSync(join(root, '.agents', 'artifacts', 'escalation-verify-limit.json'), 'utf8'));
  assert.equal(escalation.reason, 'iteration-limit');
  assert.equal(escalation.iteration, 3);
});

test('import-comment rejects incomplete or slug-mismatched state without touching local state', () => {
  assert.equal(init('import-guard').status, 0);
  const bytesBefore = readFileSync(artifact('import-guard'));
  const base = JSON.parse(bytesBefore.toString('utf8'));

  const missingMax = structuredClone(base);
  delete missingMax.maxIterations;
  const missingMaxFile = join(root, 'comment-missing-max.txt');
  writeFileSync(missingMaxFile, renderComment(missingMax), 'utf8');
  const badMax = runCli(['import-comment', '--slug', 'import-guard', '--file', missingMaxFile]);
  assert.equal(badMax.status, 2);
  assert.match(badMax.stderr, /^ERROR: /);
  assert.match(badMax.stderr, /maxIterations/);
  assert.deepEqual(readFileSync(artifact('import-guard')), bytesBefore);

  const missingStuck = structuredClone(base);
  delete missingStuck.stuckThreshold;
  const missingStuckFile = join(root, 'comment-missing-stuck.txt');
  writeFileSync(missingStuckFile, renderComment(missingStuck), 'utf8');
  const badStuck = runCli(['import-comment', '--slug', 'import-guard', '--file', missingStuckFile]);
  assert.equal(badStuck.status, 2);
  assert.match(badStuck.stderr, /^ERROR: /);
  assert.match(badStuck.stderr, /stuckThreshold/);
  assert.deepEqual(readFileSync(artifact('import-guard')), bytesBefore);

  const otherSlug = structuredClone(base);
  otherSlug.slug = 'other-slug';
  const otherSlugFile = join(root, 'comment-other-slug.txt');
  writeFileSync(otherSlugFile, renderComment(otherSlug), 'utf8');
  const badSlug = runCli(['import-comment', '--slug', 'import-guard', '--file', otherSlugFile]);
  assert.equal(badSlug.status, 2);
  assert.match(badSlug.stderr, /other-slug/);
  assert.match(badSlug.stderr, /import-guard/);
  assert.deepEqual(readFileSync(artifact('import-guard')), bytesBefore);
  assert.equal(existsSync(join(root, '.agents', 'artifacts', 'loop-other-slug.json')), false);
});

test('record verify rejects pass reports with skipped or missing base stages', () => {
  assert.equal(init('verify-gate').status, 0);
  const bytesBefore = readFileSync(artifact('verify-gate'));

  const skipped = verifyReport('pass');
  skipped.stages.lint.status = 'skipped';
  const badSkipped = recordJson('verify-gate', 'verify', 'vg-skipped', skipped);
  assert.equal(badSkipped.status, 2);
  assert.match(badSkipped.stderr, /stage "lint" was skipped; a subset run cannot satisfy the verify gate/);
  assert.deepEqual(readFileSync(artifact('verify-gate')), bytesBefore);

  const missing = verifyReport('pass');
  delete missing.stages.lint;
  const badMissing = recordJson('verify-gate', 'verify', 'vg-missing', missing);
  assert.equal(badMissing.status, 2);
  assert.match(badMissing.stderr, /stage "lint" is missing from the verify report/);
  assert.deepEqual(readFileSync(artifact('verify-gate')), bytesBefore);
});

test('init rejects a path-traversal slug and creates no file outside the artifacts dir', () => {
  const bad = init('../x');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^ERROR: invalid slug "\.\.\/x"/);
  assert.equal(existsSync(join(root, '.agents', 'x.json')), false);
  assert.equal(existsSync(join(root, '.agents', 'artifacts', 'loop-..-x.json')), false);
});

test('parseComment returns null for a state block missing maxIterations', () => {
  const state = initState({ slug: 'unit', branch: 'feat/unit', pr: 1 });
  delete state.maxIterations;
  assert.equal(parseComment(renderComment(state)), null);
});

function commentFile(name, state) {
  const file = join(root, `${name}.txt`);
  writeFileSync(file, renderComment(state), 'utf8');
  return file;
}

test('init rejects a negative pr without creating a state file', () => {
  const res = runCli(['init', '--slug', 'bad-pr', '--branch', 'feat/bad-pr', '--pr', '-1']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /^ERROR: /);
  assert.match(res.stderr, /pr/);
  assert.equal(existsSync(artifact('bad-pr')), false);
});

test('init rejects a whitespace-only branch without creating a state file', () => {
  const res = runCli(['init', '--slug', 'bad-branch', '--branch', '   ', '--pr', '1']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /^ERROR: /);
  assert.match(res.stderr, /branch/);
  assert.equal(existsSync(artifact('bad-branch')), false);
});

test('init rejects non-integer or zero budget options', () => {
  for (const [name, extra] of [
    ['bad-max-zero', ['--max-iterations', '0']],
    ['bad-max-float', ['--max-iterations', '1.5']],
    ['bad-stuck-zero', ['--stuck-threshold', '0']],
    ['bad-stuck-text', ['--stuck-threshold', 'abc']],
  ]) {
    const res = init(name, extra);
    assert.equal(res.status, 2, `${name}: ${res.stderr}`);
    assert.match(res.stderr, /^ERROR: /);
    assert.equal(existsSync(artifact(name)), false);
  }
});

test('init stores a trimmed branch and always produces a state passing validateState', () => {
  for (const [name, extra] of [
    ['valid-default', []],
    ['valid-trim', ['--branch', '  feat/trimmed  ', '--pr', '0', '--max-iterations', '2', '--stuck-threshold', '3']],
  ]) {
    const args = ['init', '--slug', name, '--branch', `feat/${name}`, '--pr', '7', ...extra];
    const res = runCli(args);
    assert.equal(res.status, 0, res.stderr);
    const state = JSON.parse(readFileSync(artifact(name), 'utf8'));
    assert.deepEqual(validateState(state), []);
    assert.equal(state.branch, name === 'valid-trim' ? 'feat/trimmed' : `feat/${name}`);
  }
  assert.deepEqual(
    validateState(initState({ slug: 'unit', branch: 'feat/unit', pr: 0 })),
    [],
  );
});

function validReviewEntry() {
  return {
    iteration: 1,
    overall: 'changes_requested',
    timestamp: '2026-12-29T00:00:00.000Z',
    fingerprints: [{ fingerprint: 'abc123', label: 'security:src/a.ts:bad input' }],
  };
}

test('import-comment rejects reviews containing null and leaves state usable for record review', () => {
  assert.equal(init('bad-review-null').status, 0);
  assert.equal(recordJson('bad-review-null', 'verify', 'brn-v', verifyReport('pass')).stdout.trim(), 'review');
  const bytesBefore = readFileSync(artifact('bad-review-null'));
  const state = JSON.parse(bytesBefore.toString('utf8'));
  state.reviews = [null];
  const res = runCli(['import-comment', '--slug', 'bad-review-null', '--file', commentFile('brn-comment', state)]);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /^ERROR: /);
  assert.match(res.stderr, /reviews\[0\]/);
  assert.deepEqual(readFileSync(artifact('bad-review-null')), bytesBefore);

  const review = recordJson('bad-review-null', 'review', 'brn-r', reviewReport('approved', []));
  assert.equal(review.status, 0, review.stderr);
  assert.equal(review.stdout.trim(), 'merge');
});

test('import-comment rejects history containing null', () => {
  assert.equal(init('bad-history-null').status, 0);
  const bytesBefore = readFileSync(artifact('bad-history-null'));
  const state = JSON.parse(bytesBefore.toString('utf8'));
  state.history = [null];
  const res = runCli(['import-comment', '--slug', 'bad-history-null', '--file', commentFile('bhn-comment', state)]);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /^ERROR: /);
  assert.match(res.stderr, /history\[0\]/);
  assert.deepEqual(readFileSync(artifact('bad-history-null')), bytesBefore);
});

test('import-comment rejects a review entry missing fingerprints', () => {
  assert.equal(init('bad-review-fp').status, 0);
  const bytesBefore = readFileSync(artifact('bad-review-fp'));
  const state = JSON.parse(bytesBefore.toString('utf8'));
  const entry = validReviewEntry();
  delete entry.fingerprints;
  state.reviews = [entry];
  const res = runCli(['import-comment', '--slug', 'bad-review-fp', '--file', commentFile('brf-comment', state)]);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /^ERROR: /);
  assert.match(res.stderr, /reviews\[0\] fingerprints/);
  assert.deepEqual(readFileSync(artifact('bad-review-fp')), bytesBefore);
});

test('validateState accepts a complete state and rejects malformed nested fields', () => {
  const good = initState({ slug: 'unit', branch: 'feat/unit', pr: 1 });
  good.history.push({
    at: '2026-12-29T00:00:01.000Z',
    event: 'verify',
    from: 'verify',
    to: 'review',
    detail: 'pass',
  });
  good.reviews.push(validReviewEntry());
  good.lastVerify = { overall: 'pass', timestamp: '2026-12-29T00:00:01.000Z' };
  good.lastReview = {
    overall: 'changes_requested',
    iteration: 1,
    timestamp: '2026-12-29T00:00:02.000Z',
  };
  good.stuck = [];
  assert.deepEqual(validateState(good), []);
  assert.equal(parseComment(renderComment(good)) !== null, true);

  const cases = [
    ['history[0] null', (s) => { s.history[0] = null; }, /history\[0\]/],
    ['history[0] empty at', (s) => { s.history[0].at = '  '; }, /history\[0\] at/],
    ['history[0] empty event', (s) => { s.history[0].event = ''; }, /history\[0\] event/],
    ['history[0] empty to', (s) => { s.history[0].to = ''; }, /history\[0\] to/],
    ['history[0] non-string detail', (s) => { delete s.history[0].detail; }, /history\[0\] detail/],
    ['history[0] invalid from', (s) => { s.history[0].from = 3; }, /history\[0\] from/],
    ['reviews[0] null', (s) => { s.reviews[0] = null; }, /reviews\[0\]/],
    ['reviews[0] bad iteration', (s) => { s.reviews[0].iteration = 0; }, /reviews\[0\] iteration/],
    ['reviews[0] bad overall', (s) => { s.reviews[0].overall = 'pass'; }, /reviews\[0\] overall/],
    ['reviews[0] empty timestamp', (s) => { s.reviews[0].timestamp = ''; }, /reviews\[0\] timestamp/],
    ['reviews[0] missing fingerprints', (s) => { delete s.reviews[0].fingerprints; }, /reviews\[0\] fingerprints/],
    ['reviews[0] null fingerprint item', (s) => { s.reviews[0].fingerprints = [null]; }, /reviews\[0\] fingerprints\[0\]/],
    ['reviews[0] empty fingerprint', (s) => { s.reviews[0].fingerprints[0].fingerprint = ''; }, /fingerprint/],
    ['reviews[0] empty label', (s) => { s.reviews[0].fingerprints[0].label = ' '; }, /label/],
    ['lastVerify non-object', (s) => { s.lastVerify = 'pass'; }, /lastVerify/],
    ['lastVerify bad overall', (s) => { s.lastVerify.overall = 'unknown'; }, /lastVerify overall/],
    ['lastVerify empty timestamp', (s) => { s.lastVerify.timestamp = ''; }, /lastVerify timestamp/],
    ['lastReview non-object', (s) => { s.lastReview = []; }, /lastReview/],
    ['lastReview bad overall', (s) => { s.lastReview.overall = 'pass'; }, /lastReview overall/],
    ['lastReview bad iteration', (s) => { s.lastReview.iteration = 0; }, /lastReview iteration/],
    ['lastReview empty timestamp', (s) => { s.lastReview.timestamp = ''; }, /lastReview timestamp/],
    ['stuck non-array', (s) => { s.stuck = {}; }, /stuck/],
  ];
  for (const [name, mutate, pattern] of cases) {
    const state = structuredClone(good);
    mutate(state);
    const errors = validateState(state);
    assert.notEqual(errors.length, 0, name);
    assert.ok(errors.some((error) => pattern.test(error)), `${name}: ${errors.join('; ')}`);
    assert.equal(parseComment(renderComment(state)), null, name);
  }
});
