import type { FlowAssertion, FlowStep, FlowTestInput } from "./tools";

export interface FlowAssertionResult {
  label: string;
  kind: 'count' | 'text-contains' | 'sum' | 'not-blank';
  expected?: string | number | boolean;
  actual?: string | number;
  passed: boolean;
}

export interface FlowTestResult {
  ran: boolean;
  passed: boolean;
  results: FlowAssertionResult[];
  failures: string[];
  notes: string[];
}

export const FLOW_HARNESS_ORIGIN_SOURCE = 'deskspawn-shell';
export const FLOW_HARNESS_RESULT_SOURCE = 'deskspawn-flow-harness';
export const FLOW_HARNESS_REQUEST_TYPE = 'flow-request';
export const FLOW_HARNESS_RESULT_TYPE = 'flow-result';
export const FLOW_HARNESS_URL_PATH = '/__deskspawn/flow-harness.js';
export const FLOW_STEP_LIMIT = 10;
export const FLOW_ASSERTION_LIMIT = 10;
export const FLOW_MAX_STRING_LENGTH = 500;
export const FLOW_HARNESS_NO_RESPONSE_NOTE = 'preview flow harness did not respond';
export const FLOW_IFRAME_UNAVAILABLE_NOTE = 'preview iframe not available';
export const FLOW_HARNESS_BUSY_NOTE = 'flow harness busy';
export const FLOW_PAYLOAD_REJECTED_NOTE = 'flow payload rejected';

const FLOW_ACTIONS: readonly FlowStep['action'][] = ['click', 'type', 'select'];
const FLOW_KINDS: readonly FlowAssertionResult['kind'][] = [
  'count',
  'text-contains',
  'sum',
  'not-blank',
];

let flowRequestSeq = 0;
let flowRequestChain: Promise<unknown> = Promise.resolve();

function clampString(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, FLOW_MAX_STRING_LENGTH) : '';
}

function sanitizeScalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return clampString(value);
  return undefined;
}

function sanitizeActual(value: unknown): string | number | undefined {
  const scalar = sanitizeScalar(value);
  return typeof scalar === 'boolean' ? undefined : scalar;
}

function sanitizeExpected(
  value: unknown,
  kind: FlowAssertionResult['kind'],
): string | number | boolean | undefined {
  if (kind === 'not-blank') return typeof value === 'boolean' ? value : undefined;
  const scalar = sanitizeScalar(value);
  return typeof scalar === 'string' || typeof scalar === 'number' ? scalar : undefined;
}

function sanitizeStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 50).map(clampString);
}

function sanitizeResults(raw: unknown): FlowAssertionResult[] {
  if (!Array.isArray(raw)) return [];
  const results: FlowAssertionResult[] = [];
  for (const item of raw.slice(0, FLOW_ASSERTION_LIMIT)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (!FLOW_KINDS.includes(r.kind as FlowAssertionResult['kind'])) continue;
    if (typeof r.passed !== 'boolean') continue;
    results.push({
      label: clampString(r.label),
      kind: r.kind as FlowAssertionResult['kind'],
      expected: sanitizeExpected(r.expected, r.kind as FlowAssertionResult['kind']),
      actual: sanitizeActual(r.actual),
      passed: r.passed,
    });
  }
  return results;
}

function sanitizeSteps(steps: FlowStep[]): FlowStep[] {
  return steps.map((step) => {
    const clean: FlowStep = {
      action: step.action,
      target: clampString(step.target),
    };
    if (step.value !== undefined) clean.value = clampString(step.value);
    return clean;
  });
}

function sanitizeAssertions(assertions: FlowAssertion[]): FlowAssertion[] {
  return assertions.map((assertion) => {
    const label = clampString(assertion.label);
    const selector = assertion.selector !== undefined ? clampString(assertion.selector) : undefined;
    const expected = sanitizeExpected(assertion.expected, assertion.kind);
    switch (assertion.kind) {
      case 'not-blank': {
        const clean: FlowAssertion = { label, kind: 'not-blank' };
        if (selector !== undefined) clean.selector = selector;
        if (typeof expected === 'boolean') clean.expected = expected;
        return clean;
      }
      default: {
        const clean: FlowAssertion = { label, kind: assertion.kind };
        if (selector !== undefined) clean.selector = selector;
        if (typeof expected === 'string' || typeof expected === 'number') clean.expected = expected;
        return clean;
      }
    }
  });
}

export interface FlowPostMessageRequest {
  source: typeof FLOW_HARNESS_ORIGIN_SOURCE;
  type: typeof FLOW_HARNESS_REQUEST_TYPE;
  id: string;
  steps: FlowStep[];
  assertions: FlowAssertion[];
}

export interface FlowPostMessageResult extends FlowTestResult {
  source: typeof FLOW_HARNESS_RESULT_SOURCE;
  type: typeof FLOW_HARNESS_RESULT_TYPE;
  id: string;
}

function isValidFlowPayload(input: FlowTestInput): boolean {
  if (!Array.isArray(input.steps) || !Array.isArray(input.assertions)) return false;
  if (input.steps.length > FLOW_STEP_LIMIT || input.assertions.length > FLOW_ASSERTION_LIMIT) return false;
  for (const step of input.steps) {
    if (!FLOW_ACTIONS.includes(step?.action)) return false;
  }
  for (const assertion of input.assertions) {
    if (!FLOW_KINDS.includes(assertion?.kind)) return false;
  }
  return true;
}

async function executeFlowRequest(
  iframe: HTMLIFrameElement,
  input: FlowTestInput,
  opts?: { timeoutMs?: number; retryMs?: number },
): Promise<FlowTestResult> {
  if (!isValidFlowPayload(input)) {
    return {
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_PAYLOAD_REJECTED_NOTE],
    };
  }

  const unavailable: FlowTestResult = {
    ran: false,
    passed: false,
    results: [],
    failures: [],
    notes: [FLOW_IFRAME_UNAVAILABLE_NOTE],
  };

  let previewOrigin: string;
  try {
    const url = new URL(iframe.src);
    if (!/^https?:$/.test(url.protocol) || !url.origin || url.origin === 'null') {
      return unavailable;
    }
    previewOrigin = url.origin;
  } catch {
    return unavailable;
  }

  let previewWindow: Window | null;
  try {
    previewWindow = iframe.contentWindow;
  } catch {
    return unavailable;
  }
  if (!previewWindow) return unavailable;

  const timeoutMs = opts?.timeoutMs ?? 15000;
  const retryMs = opts?.retryMs ?? 400;
  const id = `flow-${++flowRequestSeq}-${Math.random().toString(36).slice(2)}`;
  const request: FlowPostMessageRequest = {
    source: FLOW_HARNESS_ORIGIN_SOURCE,
    type: FLOW_HARNESS_REQUEST_TYPE,
    id,
    steps: sanitizeSteps(input.steps),
    assertions: sanitizeAssertions(input.assertions),
  };

  return new Promise<FlowTestResult>((resolve) => {
    let settled = false;
    const timers: Array<{ interval: boolean; handle: ReturnType<typeof setTimeout> }> = [];

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      for (const timer of timers) {
        if (timer.interval) clearInterval(timer.handle);
        else clearTimeout(timer.handle);
      }
    };

    const finish = (result: FlowTestResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onMessage = (event: MessageEvent) => {
      if (settled) return;
      let currentWindow: Window | null;
      try {
        currentWindow = iframe.contentWindow;
      } catch {
        return;
      }
      if (event.source !== currentWindow || event.origin !== previewOrigin) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      const msg = data as Record<string, unknown>;
      if (
        msg.source !== FLOW_HARNESS_RESULT_SOURCE ||
        msg.type !== FLOW_HARNESS_RESULT_TYPE ||
        msg.id !== id ||
        typeof msg.ran !== 'boolean' ||
        typeof msg.passed !== 'boolean'
      ) {
        return;
      }
      const notes = sanitizeStrings(msg.notes);
      if (msg.ran === false && notes.includes(FLOW_HARNESS_BUSY_NOTE)) return;
      finish({
        ran: msg.ran,
        passed: msg.passed,
        results: sanitizeResults(msg.results),
        failures: sanitizeStrings(msg.failures),
        notes,
      });
    };

    window.addEventListener('message', onMessage);

    const send = () => {
      try {
        previewWindow?.postMessage(request, previewOrigin);
      } catch {
        // The iframe may be navigating; later retries can still reach the harness.
      }
    };

    send();
    timers.push({ interval: true, handle: setInterval(send, retryMs) });
    timers.push({
      interval: false,
      handle: setTimeout(() => {
        finish({
          ran: false,
          passed: false,
          results: [],
          failures: [],
          notes: [FLOW_HARNESS_NO_RESPONSE_NOTE],
        });
      }, timeoutMs),
    });
  });
}

export function runFlowTestViaPostMessage(
  iframe: HTMLIFrameElement,
  input: FlowTestInput,
  opts?: { timeoutMs?: number; retryMs?: number },
): Promise<FlowTestResult> {
  const task = flowRequestChain.then(() => executeFlowRequest(iframe, input, opts));
  flowRequestChain = task.then(() => undefined, () => undefined);
  return task;
}
