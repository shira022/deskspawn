import fs from 'fs';
import path from 'path';
import { writeFileAtomic } from './atomic-write.js';

const FLOW_HARNESS_MARKER = 'deskspawn-flow-harness';
const FLOW_HARNESS_URL = '/__deskspawn/flow-harness.js';
const FLOW_HARNESS_PLUGIN_FILE = 'deskspawn-flow-harness.plugin.mjs';

export const FLOW_HARNESS_ALLOWED_ORIGINS: readonly string[] = [
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];
Object.freeze(FLOW_HARNESS_ALLOWED_ORIGINS);

export const FLOW_HARNESS_SCRIPT: string = `(function () {
  if (window.__deskspawnFlowHarnessInstalled) return;
  window.__deskspawnFlowHarnessInstalled = true;

  var SHELL_SOURCE = 'deskspawn-shell';
  var HARNESS_SOURCE = 'deskspawn-flow-harness';
  var REQUEST_TYPE = 'flow-request';
  var RESULT_TYPE = 'flow-result';
  var ALLOWED_ORIGINS = ${JSON.stringify(FLOW_HARNESS_ALLOWED_ORIGINS)};
  var LABEL_SELECTOR = 'button, a, [role="button"], [role="link"], input[type="submit"], input[type="button"]';
  var MAX_STEPS = 10;
  var MAX_ASSERTIONS = 10;
  var MAX_STRING_LENGTH = 500;
  var MAX_REMEMBERED_IDS = 20;
  var STORAGE_KEY = 'deskspawn-flow-harness-ids';
  var processedIds = [];
  var running = false;
  var currentId = null;

  if (window.__deskspawn_errors === undefined) {
    var capturedErrors = [];
    var capturedWarnings = [];
    window.__deskspawn_errors = capturedErrors;
    window.__deskspawn_warnings = capturedWarnings;
    function pushCaptured(list, value) {
      list.push(String(value));
      if (list.length > 50) list.shift();
    }
    function formatCapturedArgs(args) {
      return args.map(function (a) {
        if (a instanceof Error) return a.message;
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch (e) { return String(a); }
      }).join(' ');
    }
    var consoleObj = window.console || console;
    var originalError = consoleObj.error;
    consoleObj.error = function () {
      try { pushCaptured(capturedErrors, formatCapturedArgs(Array.prototype.slice.call(arguments))); } catch (e) {}
      if (typeof originalError === 'function') return originalError.apply(this, arguments);
    };
    var originalWarn = consoleObj.warn;
    consoleObj.warn = function () {
      try { pushCaptured(capturedWarnings, formatCapturedArgs(Array.prototype.slice.call(arguments))); } catch (e) {}
      if (typeof originalWarn === 'function') return originalWarn.apply(this, arguments);
    };
    window.addEventListener('error', function (event) {
      pushCaptured(capturedErrors, event && event.message ? event.message : String(event));
    });
    window.addEventListener('unhandledrejection', function (event) {
      var reason = event && event.reason;
      pushCaptured(capturedErrors, reason && reason.message ? reason.message : String(reason));
    });
  }

  function rememberId(id) {
    var stored = [];
    try {
      if (window.sessionStorage) {
        var raw = window.sessionStorage.getItem(STORAGE_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) stored = parsed;
        }
      }
    } catch (e) {}
    if (processedIds.indexOf(id) !== -1 || stored.indexOf(id) !== -1) return false;
    processedIds.push(id);
    if (processedIds.length > MAX_REMEMBERED_IDS) processedIds.shift();
    try {
      if (window.sessionStorage) {
        var merged = stored.concat([id]);
        if (merged.length > MAX_REMEMBERED_IDS) merged = merged.slice(-MAX_REMEMBERED_IDS);
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      }
    } catch (e) {}
    return true;
  }

  function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    var proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function isValidString(value) {
    return typeof value === 'string' && value.length <= MAX_STRING_LENGTH;
  }

  function isValidStep(step) {
    if (!isPlainObject(step)) return false;
    if (step.action !== 'click' && step.action !== 'type' && step.action !== 'select') return false;
    if (!isValidString(step.target)) return false;
    if (step.value !== undefined && !isValidString(step.value)) return false;
    return true;
  }

  function isValidAssertion(a) {
    if (!isPlainObject(a)) return false;
    if (a.kind !== 'count' && a.kind !== 'text-contains' && a.kind !== 'sum' && a.kind !== 'not-blank') return false;
    if (!isValidString(a.label)) return false;
    if (a.selector !== undefined && !isValidString(a.selector)) return false;
    if (a.expected !== undefined) {
      if (a.kind === 'not-blank') {
        if (typeof a.expected !== 'boolean') return false;
      } else if (typeof a.expected === 'number') {
        if (!isFinite(a.expected)) return false;
      } else if (!isValidString(a.expected)) {
        return false;
      }
    }
    return true;
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function safeQuery(doc, selector) {
    try { return doc.querySelector(selector); } catch (e) { return null; }
  }

  function safeQueryAll(doc, selector) {
    try { return Array.prototype.slice.call(doc.querySelectorAll(selector)); } catch (e) { return []; }
  }

  function targetLabel(el) {
    if (el.tagName.toLowerCase() === 'input') return (el.value || '').trim();
    return (el.textContent || '').trim();
  }

  function resolveTarget(doc, target) {
    if (typeof target !== 'string') return null;
    if (target.indexOf('text=') === 0) {
      var label = target.slice(5).trim();
      if (!label) return null;
      var candidates = safeQueryAll(doc, LABEL_SELECTOR);
      for (var i = 0; i < candidates.length; i++) {
        if (targetLabel(candidates[i]) === label) return candidates[i];
      }
      for (var j = 0; j < candidates.length; j++) {
        if (targetLabel(candidates[j]).indexOf(label) !== -1) return candidates[j];
      }
      return null;
    }
    return safeQuery(doc, target);
  }

  function firstNumber(text) {
    var normalized = String(text).replace(/(\\d),(?=\\d)/g, '$1');
    var match = normalized.match(/-?\\d+(?:\\.\\d+)?/);
    return match ? Number(match[0]) : null;
  }

  function assertionResult(base, actual, passed) {
    return {
      label: base.label,
      kind: base.kind,
      expected: base.expected,
      actual: actual,
      passed: passed
    };
  }

  function evaluateAssertion(doc, a) {
    var base = { label: a.label, kind: a.kind, expected: a.expected };
    switch (a.kind) {
      case 'count': {
        if (!a.selector || typeof a.expected === 'boolean') return assertionResult(base, undefined, false);
        var actual = safeQueryAll(doc, a.selector).length;
        return assertionResult(base, actual, actual === Number(a.expected));
      }
      case 'text-contains': {
        if (!a.selector || a.expected === undefined || a.expected === null || typeof a.expected === 'boolean') {
          return assertionResult(base, undefined, false);
        }
        var el = safeQuery(doc, a.selector);
        var text = el ? (el.textContent || '') : '';
        return assertionResult(base, text, text.indexOf(String(a.expected)) !== -1);
      }
      case 'sum': {
        if (!a.selector || typeof a.expected === 'boolean') return assertionResult(base, undefined, false);
        var total = 0;
        var els = safeQueryAll(doc, a.selector);
        for (var i = 0; i < els.length; i++) {
          var raw = els[i].getAttribute('data-value');
          if (raw === null || raw === undefined) raw = els[i].textContent || '';
          var value = firstNumber(raw);
          if (value !== null && isFinite(value)) total += value;
        }
        var expected = Number(a.expected);
        return assertionResult(base, total, isFinite(expected) && Math.abs(total - expected) <= 0.01);
      }
      case 'not-blank': {
        var raw;
        if (a.selector !== undefined) {
          var el = safeQuery(doc, a.selector);
          if (!el) return assertionResult(base, undefined, false);
          var tag = el.tagName.toLowerCase();
          raw = tag === 'input' || tag === 'textarea' || tag === 'select'
            ? (el.value != null ? String(el.value) : '')
            : (el.textContent != null ? el.textContent : '');
        } else {
          var body = doc.body;
          raw = body && (body.innerText != null ? body.innerText : (body.textContent || '')) || '';
        }
        var trimmed = String(raw).trim();
        return assertionResult(base, trimmed, (trimmed.length > 0) === (a.expected !== false));
      }
      default:
        return assertionResult(base, undefined, false);
    }
  }

  function nextFrame(win) {
    return new Promise(function (resolve) {
      if (typeof win.requestAnimationFrame === 'function') {
        win.requestAnimationFrame(function () { resolve(); });
      } else {
        setTimeout(resolve, 16);
      }
    });
  }

  async function settleAfterStep(win) {
    await Promise.race([nextFrame(win), delay(100)]);
    await Promise.race([nextFrame(win), delay(100)]);
    await delay(60);
  }

  function typeIntoTarget(win, el, value) {
    var tag = el.tagName.toLowerCase();
    var ctor = tag === 'input' ? win.HTMLInputElement
      : tag === 'textarea' ? win.HTMLTextAreaElement
      : tag === 'select' ? win.HTMLSelectElement
      : null;
    var descriptor = ctor && ctor.prototype
      ? Object.getOwnPropertyDescriptor(ctor.prototype, 'value')
      : null;
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
  }

  function optionDisabled(el) {
    if (el.disabled === true) return true;
    var parent = el.parentElement;
    while (parent) {
      var tag = parent.tagName ? parent.tagName.toLowerCase() : '';
      if (tag === 'select') break;
      if (tag === 'optgroup' && parent.disabled === true) return true;
      parent = parent.parentElement;
    }
    return false;
  }

  function hasEnabledOption(select, value) {
    var options = select.options;
    if (!options) return true;
    for (var i = 0; i < options.length; i++) {
      if (options[i].value === value && !optionDisabled(options[i])) return true;
    }
    return false;
  }

  function findSelectOwner(el) {
    var owner = el.closest ? el.closest('select') : null;
    if (owner) return owner;
    var parent = el.parentElement;
    while (parent) {
      if (parent.tagName && parent.tagName.toLowerCase() === 'select') return parent;
      parent = parent.parentElement;
    }
    return null;
  }

  function selectStepNote(outcome, step) {
    if (outcome === 'disabled') return 'flow target disabled: ' + step.target;
    if (outcome === 'not-select') return 'flow select target is not a <select> or <option>: ' + step.target;
    if (outcome === 'no-owner-select') return 'flow target has no owning select: ' + step.target;
    return 'flow select option not found: ' + (step.value === undefined || step.value === null ? '' : step.value);
  }

  function selectOwnerValue(win, el, value) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'select') {
      if (el.disabled === true) return 'disabled';
      if (value !== undefined && value !== '') {
        if (!hasEnabledOption(el, value)) return 'option-not-found';
        typeIntoTarget(win, el, value);
        return 'applied';
      }
      var current = el.value === undefined ? '' : el.value;
      if (!hasEnabledOption(el, current)) return 'option-not-found';
      typeIntoTarget(win, el, current);
      return 'applied';
    }
    if (tag === 'option') {
      var select = findSelectOwner(el);
      if (optionDisabled(el) || (select && select.disabled === true)) return 'disabled';
      if (!select) return 'no-owner-select';
      var resolved = (value === undefined || value === '') ? el.value : value;
      if (!hasEnabledOption(select, resolved)) return 'option-not-found';
      typeIntoTarget(win, select, resolved);
      return 'applied';
    }
    return 'not-select';
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    if (ALLOWED_ORIGINS.indexOf(event.origin) === -1) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.source !== SHELL_SOURCE || data.type !== REQUEST_TYPE) return;
    if (typeof data.id !== 'string' || data.id.length > 100) return;
    if (!Array.isArray(data.steps) || !Array.isArray(data.assertions)) return;
    if (data.steps.length > MAX_STEPS || data.assertions.length > MAX_ASSERTIONS) return;

    for (var s = 0; s < data.steps.length; s++) {
      if (!isValidStep(data.steps[s])) return;
    }
    for (var a = 0; a < data.assertions.length; a++) {
      if (!isValidAssertion(data.assertions[a])) return;
    }

    if (running) {
      if (data.id === currentId) return;
      window.parent.postMessage({
        source: HARNESS_SOURCE,
        type: RESULT_TYPE,
        id: data.id,
        ran: false,
        passed: false,
        results: [],
        failures: [],
        notes: ['flow harness busy']
      }, event.origin);
      return;
    }
    if (!rememberId(data.id)) return;
    running = true;
    currentId = data.id;

    (async function (targetOrigin) {
      var doc = window.document;
      var notes = [];
      for (var i = 0; i < data.steps.length; i++) {
        var step = data.steps[i];
        try {
          var el = resolveTarget(doc, step.target);
          if (!el) {
            notes.push('flow target not found: ' + step.target);
            await settleAfterStep(window);
            continue;
          }
          if (step.action === 'click') {
            if (el.tagName.toLowerCase() === 'option') {
              var clickOutcome = selectOwnerValue(window, el, undefined);
              if (clickOutcome !== 'applied') notes.push(selectStepNote(clickOutcome, step));
            } else if (typeof el.click === 'function') {
              el.click();
            } else {
              el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
            }
          } else if (step.action === 'select') {
            if (typeof el.focus === 'function') el.focus();
            var selectOutcome = selectOwnerValue(window, el, step.value);
            if (selectOutcome !== 'applied') notes.push(selectStepNote(selectOutcome, step));
          } else {
            if (typeof el.focus === 'function') el.focus();
            typeIntoTarget(window, el, step.value === undefined ? '' : step.value);
          }
          await settleAfterStep(window);
        } catch (e) {
          notes.push('flow step failed: ' + (e && e.message ? e.message : String(e)));
        }
      }

      var results = [];
      var failures = [];
      for (var j = 0; j < data.assertions.length; j++) {
        var assertion = data.assertions[j];
        var result;
        try {
          result = evaluateAssertion(doc, assertion);
          for (var attempt = 1; attempt < 3 && !result.passed; attempt++) {
            await delay(150);
            result = evaluateAssertion(doc, assertion);
          }
        } catch (e) {
          notes.push('assertion failed: ' + (e && e.message ? e.message : String(e)));
          result = {
            label: assertion.label,
            kind: assertion.kind,
            expected: assertion.expected,
            actual: undefined,
            passed: false
          };
        }
        results.push(result);
        if (!result.passed) failures.push(assertion.label);
      }

      var errors = window.__deskspawn_errors;
      if (Array.isArray(errors)) {
        for (var k = Math.max(0, errors.length - 10); k < errors.length; k++) {
          notes.push(String(errors[k]).slice(0, MAX_STRING_LENGTH));
        }
      }

      window.parent.postMessage({
        source: HARNESS_SOURCE,
        type: RESULT_TYPE,
        id: data.id,
        ran: true,
        passed: failures.length === 0,
        results: results,
        failures: failures,
        notes: notes
      }, targetOrigin);
    })(event.origin).then(function () { running = false; currentId = null; }, function () { running = false; currentId = null; });
  });
})();`;

export const PLUGIN_FILE_CONTENT = `const FLOW_HARNESS_SCRIPT = ${JSON.stringify(FLOW_HARNESS_SCRIPT)};

export default function flowHarnessPlugin() {
  return {
    name: 'deskspawn-flow-harness',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const method = String(req.method || 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD') return next();
        const pathname = String(req.url || '').split('?')[0];
        if (pathname !== '${FLOW_HARNESS_URL}') return next();
        res.setHeader('Content-Type', 'text/javascript');
        res.setHeader('Cache-Control', 'no-store');
        if (method === 'HEAD') {
          res.end();
          return;
        }
        res.end(FLOW_HARNESS_SCRIPT);
      });
    },
    transformIndexHtml(html) {
      const tag = '<script src="${FLOW_HARNESS_URL}"></script>';
      if (html.includes(tag)) return { html, tags: [] };
      return {
        html,
        tags: [{ tag: 'script', attrs: { src: '${FLOW_HARNESS_URL}' }, injectTo: 'head-prepend' }],
      };
    },
  };
}
`;

const FLOW_HARNESS_IMPORT_PATTERN = /import[ \t]+flowHarnessPlugin[ \t]+from[ \t]+['"][^'"\r\n]*deskspawn-flow-harness\.plugin(?:\.mjs)?['"][ \t]*;?/g;
const ANY_IMPORT_BINDING = /import[ \t]+([A-Za-z_$][A-Za-z0-9_$]*)[ \t]+from[ \t]+['"]([^'"\r\n]*)['"]/g;
const OUR_PLUGIN_SPECIFIER = /^[^'"\r\n]*deskspawn-flow-harness\.plugin(?:\.mjs)?$/;
const PLUGINS_ARRAY_ANCHOR = /(?:^[ \t]*|[{,;][ \t]*)plugins[ \t]*:\s*\[/mg;
const FLOW_HARNESS_CALL_PATTERN = /(^|[^A-Za-z0-9_$])flowHarnessPlugin\s*\(/;
const FLOW_HARNESS_LOCAL_DECLARATION_PATTERN = /\b(?:function|class|const|let|var)\s+flowHarnessPlugin\b/;
const REGEX_CONTEXT_CHARS = '=(,:[{;';

type TextRange = { start: number; end: number };

function isCommentRange(content: string, range: TextRange): boolean {
  return content.startsWith('//', range.start) || content.startsWith('/*', range.start);
}

function hasRegexContext(content: string, slashIndex: number, ranges: TextRange[]): boolean {
  let cursor = slashIndex - 1;
  while (cursor >= 0) {
    if (/\s/.test(content[cursor])) {
      cursor--;
      continue;
    }
    const ignored = ranges.find((r) => cursor >= r.start && cursor < r.end);
    if (ignored && isCommentRange(content, ignored)) {
      cursor = ignored.start - 1;
      continue;
    }
    break;
  }
  if (cursor < 0) return false;
  if (REGEX_CONTEXT_CHARS.includes(content[cursor])) return true;
  let wordStart = cursor;
  while (wordStart > 0 && /[A-Za-z0-9_$]/.test(content[wordStart - 1])) wordStart--;
  const word = content.slice(wordStart, cursor + 1);
  return word === 'return' && (wordStart === 0 || !/[A-Za-z0-9_$]/.test(content[wordStart - 1]));
}

function scanRegexLiteral(content: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < content.length) {
    const ch = content[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      i++;
      continue;
    }
    if (ch === ']') {
      inClass = false;
      i++;
      continue;
    }
    if (ch === '/' && !inClass) {
      i++;
      while (i < content.length && /[A-Za-z]/.test(content[i])) i++;
      return i;
    }
    i++;
  }
  return -1;
}

function findIgnoredRanges(content: string): TextRange[] {
  const ranges: TextRange[] = [];
  let i = 0;
  while (i < content.length) {
    const ch = content[i];
    if (ch === '/' && content[i + 1] === '/') {
      const start = i;
      const lineEnd = content.indexOf('\n', i + 2);
      i = lineEnd === -1 ? content.length : lineEnd;
      ranges.push({ start, end: i });
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      const start = i;
      const blockEnd = content.indexOf('*/', i + 2);
      i = blockEnd === -1 ? content.length : blockEnd + 2;
      ranges.push({ start, end: i });
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      const start = i;
      i++;
      while (i < content.length) {
        if (content[i] === '\\') {
          i += 2;
          continue;
        }
        if (content[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      ranges.push({ start, end: Math.min(i, content.length) });
      continue;
    }
    if (ch === '/' && hasRegexContext(content, i, ranges)) {
      const end = scanRegexLiteral(content, i);
      if (end !== -1) {
        ranges.push({ start: i, end });
        i = end;
        continue;
      }
    }
    i++;
  }
  return ranges;
}

function isInRanges(index: number, ranges: TextRange[]): boolean {
  return ranges.some((r) => index >= r.start && index < r.end);
}

function blankRanges(content: string, ranges: TextRange[], start: number, end: number): string {
  let result = '';
  let cursor = start;
  for (const r of ranges) {
    if (r.end <= start || r.start >= end) continue;
    const from = Math.max(r.start, start);
    const to = Math.min(r.end, end);
    result += content.slice(cursor, from) + ' '.repeat(to - from);
    cursor = to;
  }
  return result + content.slice(cursor, end);
}

function findPluginsAnchor(content: string, ranges: TextRange[]): RegExpExecArray | null {
  const anchor = new RegExp(PLUGINS_ARRAY_ANCHOR.source, PLUGINS_ARRAY_ANCHOR.flags);
  for (let match = anchor.exec(content); match; match = anchor.exec(content)) {
    if (!isInRanges(match.index, ranges)) return match;
  }
  return null;
}

function findArrayClose(content: string, openBracket: number, ranges: TextRange[]): number {
  let depth = 0;
  for (let i = openBracket; i < content.length; i++) {
    if (isInRanges(i, ranges)) continue;
    if (content[i] === '[') depth++;
    else if (content[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function pluginsArrayHasFlowHarnessCall(
  content: string,
  anchor: RegExpExecArray,
  ranges: TextRange[],
): boolean {
  const openBracket = anchor.index + anchor[0].length - 1;
  const closeBracket = findArrayClose(content, openBracket, ranges);
  if (closeBracket === -1) return false;
  const body = blankRanges(content, ranges, openBracket + 1, closeBracket);
  return FLOW_HARNESS_CALL_PATTERN.test(body);
}

function hasForeignFlowHarnessImport(content: string, ranges: TextRange[]): boolean {
  const pattern = new RegExp(ANY_IMPORT_BINDING.source, ANY_IMPORT_BINDING.flags);
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    if (isInRanges(match.index, ranges)) continue;
    const isOurModule = OUR_PLUGIN_SPECIFIER.test(match[2]);
    if (isOurModule !== (match[1] === 'flowHarnessPlugin')) return true;
  }
  return false;
}

function hasLocalFlowHarnessDeclaration(content: string, ranges: TextRange[]): boolean {
  return FLOW_HARNESS_LOCAL_DECLARATION_PATTERN.test(blankRanges(content, ranges, 0, content.length));
}

function detectLineEnding(content: string): string {
  const firstNewline = content.indexOf('\n');
  return firstNewline > 0 && content[firstNewline - 1] === '\r' ? '\r\n' : '\n';
}

function normalizeFlowHarnessImports(
  content: string,
  ranges: TextRange[],
  canonicalImport: string,
): { text: string; keptCanonical: boolean } {
  let text = '';
  let cursor = 0;
  let keptCanonical = false;
  const pattern = new RegExp(FLOW_HARNESS_IMPORT_PATTERN.source, FLOW_HARNESS_IMPORT_PATTERN.flags);
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    if (isInRanges(match.index, ranges)) continue;
    text += content.slice(cursor, match.index);
    if (match[0] === canonicalImport && !keptCanonical) {
      text += match[0];
      keptCanonical = true;
    }
    cursor = match.index + match[0].length;
  }
  return { text: text + content.slice(cursor), keptCanonical };
}

function leadingHeaderEnd(content: string): number {
  let index = 0;
  let foundComment = false;
  while (index < content.length) {
    let cursor = index;
    while (cursor < content.length && /\s/.test(content[cursor])) cursor++;
    if (content.startsWith('//', cursor)) {
      foundComment = true;
      const lineEnd = content.indexOf('\n', cursor);
      index = lineEnd === -1 ? content.length : lineEnd + 1;
      continue;
    }
    if (content.startsWith('/*', cursor)) {
      const commentEnd = content.indexOf('*/', cursor + 2);
      if (commentEnd === -1) return foundComment ? cursor : 0;
      foundComment = true;
      index = commentEnd + 2;
      continue;
    }
    return foundComment ? cursor : 0;
  }
  return foundComment ? index : 0;
}

/**
 * Inject the serve-only flow harness plugin into a generated app's vite.config.ts.
 * The plugin file lives at the project root (not .deskspawn/) because exported
 * apps exclude .deskspawn/ and must keep a valid import in vite.config.ts.
 */
export function patchViteConfigForFlowHarness(projectDir: string): boolean {
  const viteConfigPath = path.join(projectDir, 'vite.config.ts');
  const importLine = `import flowHarnessPlugin from './${FLOW_HARNESS_PLUGIN_FILE}';`;
  try {
    try {
      if (fs.lstatSync(viteConfigPath).isSymbolicLink()) {
        console.warn('[flow-harness] Refusing to patch symlinked vite.config.ts');
        return false;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        console.warn('[flow-harness] vite.config.ts not found; skipping flow harness injection');
        return false;
      }
      console.warn('[flow-harness] Failed to inspect vite.config.ts:', e);
      return false;
    }

    const projectRealPath = fs.realpathSync(projectDir);
    const configRealPath = fs.realpathSync(viteConfigPath);
    if (!configRealPath.startsWith(projectRealPath + path.sep)) {
      console.warn('[flow-harness] Refusing to patch vite.config.ts outside project dir');
      return false;
    }

    const content = fs.readFileSync(viteConfigPath, 'utf-8');
    const ranges = findIgnoredRanges(content);
    const anchor = findPluginsAnchor(content, ranges);
    if (!anchor) {
      console.warn('[flow-harness] No plugins: [ anchor in vite.config.ts; skipping flow harness injection');
      return false;
    }

    const openBracket = anchor.index + anchor[0].length - 1;
    if (findArrayClose(content, openBracket, ranges) === -1) {
      console.warn('[flow-harness] Unclosed plugins array in vite.config.ts; skipping flow harness injection');
      return false;
    }
    const hasCall = pluginsArrayHasFlowHarnessCall(content, anchor, ranges);
    if (hasForeignFlowHarnessImport(content, ranges)) {
      console.warn('[flow-harness] Refusing to patch vite.config.ts with a foreign flowHarnessPlugin import');
      return false;
    }
    if (hasLocalFlowHarnessDeclaration(content, ranges)) {
      console.warn('[flow-harness] Refusing to patch vite.config.ts with a local flowHarnessPlugin declaration');
      return false;
    }

    const { text: normalized, keptCanonical } = normalizeFlowHarnessImports(content, ranges, importLine);

    const pluginPath = path.join(projectDir, FLOW_HARNESS_PLUGIN_FILE);
    try {
      if (fs.lstatSync(pluginPath).isSymbolicLink()) {
        console.warn('[flow-harness] Refusing to overwrite symlink at ' + FLOW_HARNESS_PLUGIN_FILE);
        return false;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[flow-harness] Failed to inspect plugin file:', e);
        return false;
      }
    }
    if (!fs.existsSync(pluginPath) || fs.readFileSync(pluginPath, 'utf-8') !== PLUGIN_FILE_CONTENT) {
      writeFileAtomic(projectDir, FLOW_HARNESS_PLUGIN_FILE, PLUGIN_FILE_CONTENT);
    }

    if (keptCanonical && hasCall) return false;

    let patched = normalized;
    if (!keptCanonical) {
      const eol = detectLineEnding(content);
      const header = `// ${FLOW_HARNESS_MARKER}${eol}${importLine}${eol}`;
      const insertAt = leadingHeaderEnd(normalized);
      patched = normalized.slice(0, insertAt) + header + normalized.slice(insertAt);
    }
    if (!hasCall) {
      const patchedAnchor = findPluginsAnchor(patched, findIgnoredRanges(patched));
      if (!patchedAnchor) {
        console.warn('[flow-harness] No plugins: [ anchor in vite.config.ts; skipping flow harness injection');
        return false;
      }
      const insertAt = patchedAnchor.index + patchedAnchor[0].length;
      const rest = patched.slice(insertAt);
      const insertion = /^[ \t]*\]/.test(rest)
        ? 'flowHarnessPlugin()'
        : /^[ \t]*\r?\n/.test(rest)
          ? 'flowHarnessPlugin(),'
          : 'flowHarnessPlugin(), ';
      patched = patched.slice(0, insertAt) + insertion + patched.slice(insertAt);
    }
    writeFileAtomic(projectDir, 'vite.config.ts', patched);
    return true;
  } catch (e) {
    console.warn('[flow-harness] Failed to patch vite.config.ts:', e);
    return false;
  }
}
