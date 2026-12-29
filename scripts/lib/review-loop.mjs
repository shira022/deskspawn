import { createHash } from 'node:crypto';

import { buildSteps } from './verify-steps.mjs';

export const SCHEMA = 'review-loop/v1';
export const PHASES = ['verify', 'review', 'fix', 'merge', 'escalated'];
export const BLOCKING_SEVERITIES = ['critical', 'high', 'medium'];
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const VERIFY_OUTCOMES = ['pass', 'fail'];
const REVIEW_OUTCOMES = ['approved', 'changes_requested'];
const COMMENT_MARKER = '<!-- deskspawn-review-loop:state -->';
const FENCE = '```json review-loop';

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function timestamp(now) {
  return now === undefined || now === null ? new Date().toISOString() : now;
}

function appendHistory(state, event, from, to, detail, at) {
  state.history.push({ at, event, from, to, detail });
  state.updatedAt = at;
  state.phase = to;
}

export function isBlocking(severity) {
  return BLOCKING_SEVERITIES.includes(severity);
}

export function assertSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
    return `invalid slug "${slug}"`;
  }
  return null;
}

export function initState({ slug, branch, pr, maxIterations = 5, stuckThreshold = 5, now } = {}) {
  const at = timestamp(now);
  return {
    schema: SCHEMA,
    slug,
    branch,
    pr,
    phase: 'verify',
    iteration: 0,
    maxIterations,
    stuckThreshold,
    createdAt: at,
    updatedAt: at,
    history: [{ at, event: 'init', from: null, to: 'verify', detail: '' }],
    reviews: [],
    lastVerify: null,
    lastReview: null,
  };
}

export function validateState(state) {
  const errors = [];
  if (!isObject(state)) {
    return ['state must be an object'];
  }
  if (state.schema !== SCHEMA) {
    errors.push(`state schema must be "${SCHEMA}"`);
  }
  for (const key of ['slug', 'branch', 'createdAt', 'updatedAt']) {
    if (!isNonEmptyString(state[key])) {
      errors.push(`state ${key} must be a non-empty string`);
    }
  }
  if (!PHASES.includes(state.phase)) {
    errors.push(`state phase must be one of ${PHASES.join(', ')}`);
  }
  if (!Number.isInteger(state.iteration) || state.iteration < 0) {
    errors.push('state iteration must be an integer >= 0');
  }
  if (!Number.isInteger(state.maxIterations) || state.maxIterations < 1) {
    errors.push('state maxIterations must be an integer >= 1');
  }
  if (!Number.isInteger(state.stuckThreshold) || state.stuckThreshold < 1) {
    errors.push('state stuckThreshold must be an integer >= 1');
  }
  if (!Number.isInteger(state.pr) || state.pr < 0) {
    errors.push('state pr must be an integer >= 0');
  }
  for (const key of ['history', 'reviews']) {
    if (!Array.isArray(state[key])) {
      errors.push(`state ${key} must be an array`);
    }
  }
  if (Array.isArray(state.history)) {
    for (let i = 0; i < state.history.length; i += 1) {
      const entry = state.history[i];
      const path = `history[${i}]`;
      if (!isObject(entry)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      for (const key of ['at', 'event', 'to']) {
        if (!isNonEmptyString(entry[key])) {
          errors.push(`${path} ${key} must be a non-empty string`);
        }
      }
      if (typeof entry.detail !== 'string') {
        errors.push(`${path} detail must be a string`);
      }
      if (entry.from !== null && typeof entry.from !== 'string') {
        errors.push(`${path} from must be a string or null`);
      }
    }
  }
  if (Array.isArray(state.reviews)) {
    for (let i = 0; i < state.reviews.length; i += 1) {
      const entry = state.reviews[i];
      const path = `reviews[${i}]`;
      if (!isObject(entry)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      if (!Number.isInteger(entry.iteration) || entry.iteration < 1) {
        errors.push(`${path} iteration must be an integer >= 1`);
      }
      if (!REVIEW_OUTCOMES.includes(entry.overall)) {
        errors.push(`${path} overall must be one of ${REVIEW_OUTCOMES.join(', ')}`);
      }
      if (!isNonEmptyString(entry.timestamp)) {
        errors.push(`${path} timestamp must be a non-empty string`);
      }
      if (!Array.isArray(entry.fingerprints)) {
        errors.push(`${path} fingerprints must be an array`);
      } else {
        for (let j = 0; j < entry.fingerprints.length; j += 1) {
          const item = entry.fingerprints[j];
          const itemPath = `${path} fingerprints[${j}]`;
          if (!isObject(item)) {
            errors.push(`${itemPath} must be an object`);
            continue;
          }
          for (const key of ['fingerprint', 'label']) {
            if (!isNonEmptyString(item[key])) {
              errors.push(`${itemPath} ${key} must be a non-empty string`);
            }
          }
        }
      }
    }
  }
  if (state.lastVerify !== null && state.lastVerify !== undefined) {
    if (!isObject(state.lastVerify)) {
      errors.push('lastVerify must be an object');
    } else {
      if (!VERIFY_OUTCOMES.includes(state.lastVerify.overall)) {
        errors.push('lastVerify overall must be "pass" or "fail"');
      }
      if (!isNonEmptyString(state.lastVerify.timestamp)) {
        errors.push('lastVerify timestamp must be a non-empty string');
      }
    }
  }
  if (state.lastReview !== null && state.lastReview !== undefined) {
    if (!isObject(state.lastReview)) {
      errors.push('lastReview must be an object');
    } else {
      if (!REVIEW_OUTCOMES.includes(state.lastReview.overall)) {
        errors.push(`lastReview overall must be one of ${REVIEW_OUTCOMES.join(', ')}`);
      }
      if (!Number.isInteger(state.lastReview.iteration) || state.lastReview.iteration < 1) {
        errors.push('lastReview iteration must be an integer >= 1');
      }
      if (!isNonEmptyString(state.lastReview.timestamp)) {
        errors.push('lastReview timestamp must be a non-empty string');
      }
    }
  }
  if (state.stuck !== undefined && !Array.isArray(state.stuck)) {
    errors.push('stuck must be an array');
  }
  return errors;
}

export function validateVerifyReport(report) {
  const errors = [];
  if (!isObject(report)) {
    return ['verify report must be an object'];
  }
  if (!VERIFY_OUTCOMES.includes(report.overall)) {
    errors.push('verify report overall must be "pass" or "fail"');
  }
  if (!isObject(report.stages)) {
    errors.push('verify report stages must be an object');
  } else if (report.overall === 'pass') {
    for (const [name, stage] of Object.entries(report.stages)) {
      const status = isObject(stage) ? stage.status : undefined;
      if (status === 'fail') {
        errors.push(`verify report is self-contradictory: overall pass but stage "${name}" failed`);
      } else if (status === 'skipped') {
        errors.push(`stage "${name}" was skipped; a subset run cannot satisfy the verify gate`);
      } else if (status !== 'pass') {
        errors.push(`stage "${name}" must have status "pass"`);
      }
    }
    for (const step of buildSteps()) {
      if (!Object.hasOwn(report.stages, step.id)) {
        errors.push(`stage "${step.id}" is missing from the verify report`);
      }
    }
  }
  return errors;
}

export function validateReviewReport(report) {
  const errors = [];
  if (!isObject(report)) {
    return ['review report must be an object'];
  }
  if (!REVIEW_OUTCOMES.includes(report.overall)) {
    errors.push('review report overall must be "approved" or "changes_requested"');
  }
  if (!isObject(report.dimensions)) {
    errors.push('review report dimensions must be an object');
    return errors;
  }
  const dimensionNames = Object.keys(report.dimensions);
  if (dimensionNames.length === 0) {
    errors.push('review report dimensions must not be empty');
  }
  let blocking = 0;
  for (const name of dimensionNames) {
    const dimension = report.dimensions[name];
    if (!isObject(dimension)) {
      errors.push(`review dimension "${name}" must be an object`);
      continue;
    }
    if (!Array.isArray(dimension.issues)) {
      errors.push(`review dimension "${name}" issues must be an array`);
      continue;
    }
    for (let i = 0; i < dimension.issues.length; i += 1) {
      const issue = dimension.issues[i];
      if (!isObject(issue)) {
        errors.push(`review dimension "${name}" issue ${i} must be an object`);
        continue;
      }
      for (const field of ['severity', 'file', 'description']) {
        if (issue[field] === undefined || issue[field] === null || issue[field] === '') {
          errors.push(`review dimension "${name}" issue ${i} is missing "${field}"`);
        }
      }
      if (!SEVERITIES.includes(issue.severity)) {
        errors.push(`review dimension "${name}" issue ${i} has invalid severity "${issue.severity}"`);
      } else if (isBlocking(issue.severity)) {
        blocking += 1;
      }
    }
  }
  if (report.overall === 'changes_requested' && blocking === 0) {
    errors.push('review report is changes_requested but contains no blocking issues');
  }
  if (report.overall === 'approved' && blocking > 0) {
    errors.push(
      `review report is self-contradictory: approved but contains ${blocking} blocking issue(s)`,
    );
  }
  return errors;
}

export function validateFixLog(log) {
  const errors = [];
  if (!isObject(log)) {
    return ['fix log must be an object'];
  }
  if (!Number.isInteger(log.iteration) || log.iteration < 1) {
    errors.push('fix log iteration must be a positive integer');
  }
  if (!Array.isArray(log.fixes)) {
    errors.push('fix log fixes must be an array');
  }
  return errors;
}

function normalizeText(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

export function reviewFingerprints(report) {
  if (!isObject(report) || !isObject(report.dimensions)) {
    return [];
  }
  const seen = new Map();
  for (const [dimensionName, dimension] of Object.entries(report.dimensions)) {
    if (!isObject(dimension) || !Array.isArray(dimension.issues)) {
      continue;
    }
    for (const issue of dimension.issues) {
      if (!isObject(issue) || !isBlocking(issue.severity)) {
        continue;
      }
      const description = normalizeText(issue.description ?? '').slice(0, 80);
      const label = `${dimensionName}:${issue.file ?? ''}:${description}`;
      const normalized = label.toLowerCase().replace(/\s+/g, ' ').trim();
      const fingerprint = createHash('sha1').update(normalized).digest('hex').slice(0, 12);
      if (!seen.has(fingerprint)) {
        seen.set(fingerprint, { fingerprint, label });
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
}

export function applyVerify(state, report, now) {
  const errors = [];
  if (state.phase !== 'verify') {
    errors.push(`cannot apply verify report in phase "${state.phase}"`);
  }
  errors.push(...validateVerifyReport(report));
  if (errors.length > 0) {
    return { state, errors };
  }
  const at = timestamp(now);
  const next = structuredClone(state);
  next.lastVerify = { overall: report.overall, timestamp: at };
  let phase = 'review';
  if (report.overall === 'fail') {
    next.iteration = state.iteration + 1;
    phase = next.iteration > state.maxIterations ? 'escalated' : 'fix';
  }
  appendHistory(next, 'verify', state.phase, phase, report.overall, at);
  const escalation = phase === 'escalated' ? createEscalation(next, 'iteration-limit', at) : null;
  return { state: next, errors: [], escalation };
}

export function createEscalation(state, reason, now) {
  const at = timestamp(now);
  const threshold = Number.isInteger(state.stuckThreshold) ? state.stuckThreshold : 5;
  return {
    slug: state.slug,
    reason,
    iteration: state.iteration,
    phase: state.phase,
    stuck: stuckFingerprints(state.reviews ?? [], threshold),
    reviews: structuredClone(state.reviews ?? []),
    createdAt: at,
  };
}

function stuckFingerprints(reviews, threshold) {
  const labels = new Map();
  for (const entry of reviews) {
    for (const item of entry.fingerprints ?? []) {
      if (!labels.has(item.fingerprint)) {
        labels.set(item.fingerprint, item.label);
      }
    }
  }
  const stuck = [];
  for (const [fingerprint, label] of labels) {
    let count = 0;
    for (let i = reviews.length - 1; i >= 0; i -= 1) {
      const found = (reviews[i].fingerprints ?? []).some((item) => item.fingerprint === fingerprint);
      if (!found) {
        break;
      }
      count += 1;
    }
    if (count >= threshold) {
      stuck.push({ fingerprint, label });
    }
  }
  return stuck.sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
}

export function applyReview(state, report, now) {
  const errors = [];
  if (state.phase !== 'review') {
    errors.push(`cannot apply review report in phase "${state.phase}"`);
  }
  errors.push(...validateReviewReport(report));
  if (errors.length > 0) {
    return { state, errors, escalation: null };
  }
  const at = timestamp(now);
  const next = structuredClone(state);
  const fingerprints = reviewFingerprints(report);
  const overall = report.overall;
  const iteration = state.iteration + 1;
  let phase;
  let escalation = null;

  if (overall === 'approved') {
    phase = 'merge';
  } else if (iteration > state.maxIterations) {
    phase = 'escalated';
  } else {
    phase = 'fix';
  }

  next.iteration = iteration;
  next.reviews.push({ iteration, overall, timestamp: at, fingerprints });
  next.lastReview = { overall, iteration, timestamp: at };
  appendHistory(next, 'review', state.phase, phase, overall, at);

  const stuck = stuckFingerprints(next.reviews, state.stuckThreshold);
  if (stuck.length > 0 && next.phase !== 'escalated') {
    next.phase = 'escalated';
    next.history[next.history.length - 1].to = 'escalated';
  }
  if (next.phase === 'escalated') {
    escalation = createEscalation(
      next,
      stuck.length > 0 && phase !== 'escalated' ? 'stuck-issue' : 'iteration-limit',
      at,
    );
  }
  return { state: next, errors: [], escalation };
}

export function applyFix(state, log, now) {
  const errors = [];
  if (state.phase !== 'fix') {
    errors.push(`cannot apply fix log in phase "${state.phase}"`);
  }
  errors.push(...validateFixLog(log));
  if (isObject(log) && Number.isInteger(log.iteration) && log.iteration !== state.iteration) {
    errors.push(`fix log iteration ${log.iteration} does not match state iteration ${state.iteration}`);
  }
  if (errors.length > 0) {
    return { state, errors };
  }
  const at = timestamp(now);
  const next = structuredClone(state);
  appendHistory(next, 'fix', state.phase, 'verify', `iteration ${log.iteration}`, at);
  return { state: next, errors: [] };
}

export function nextAction(state) {
  const slug = state.slug;
  switch (state.phase) {
    case 'verify':
      return {
        action: 'verify',
        hint: 'Run the local verification pipeline and record the verify report.',
        command: `node scripts/verify.mjs --slug ${slug}`,
      };
    case 'review':
      return {
        action: 'review',
        hint: `Run the review skill in a fresh session and save .agents/artifacts/review-report-${slug}.json`,
        command: `node scripts/review-loop.mjs record review --slug ${slug} --report .agents/artifacts/review-report-${slug}.json`,
      };
    case 'fix':
      return {
        action: 'fix',
        hint: `Run the fix skill from the review report and save .agents/artifacts/fix-log-${slug}-${state.iteration}.json`,
        command: `node scripts/review-loop.mjs record fix --slug ${slug} --log .agents/artifacts/fix-log-${slug}-${state.iteration}.json`,
      };
    case 'merge':
      return {
        action: 'merge',
        hint: 'Review approved; merge per the merge skill.',
        command: '',
      };
    case 'escalated':
      return {
        action: 'escalated',
        hint: `Human intervention required; see .agents/artifacts/escalation-${slug}.json`,
        command: '',
      };
    default:
      return { action: state.phase, hint: 'Unknown phase; inspect the state file.', command: '' };
  }
}

export function renderComment(state) {
  const hint = nextAction(state).hint;
  return [
    COMMENT_MARKER,
    `## Review loop — ${state.branch}`,
    '',
    '| phase | iteration |',
    '|---|---|',
    `| ${state.phase} | ${state.iteration}/${state.maxIterations} |`,
    '',
    `Next: ${hint}`,
    '',
    FENCE,
    JSON.stringify(state, null, 2),
    '```',
    '',
  ].join('\n');
}

export function extractCommentState(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const start = text.indexOf(FENCE);
  if (start === -1) {
    return null;
  }
  const afterFence = text.slice(start + FENCE.length);
  if (!/^[ \t]*\r?\n/.test(afterFence)) {
    return null;
  }
  const end = afterFence.indexOf('```');
  if (end === -1) {
    return null;
  }
  try {
    const parsed = JSON.parse(afterFence.slice(0, end));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseComment(text) {
  const parsed = extractCommentState(text);
  if (!parsed || validateState(parsed).length > 0) {
    return null;
  }
  return parsed;
}
