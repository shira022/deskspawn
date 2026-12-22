import fs from 'fs';
import path from 'path';

const FLOW_HARNESS_MARKER = 'deskspawn-flow-harness';
const FLOW_HARNESS_URL = '/__deskspawn/flow-harness.js';
const FLOW_HARNESS_PLUGIN_FILE = 'deskspawn-flow-harness.plugin.mjs';

export const FLOW_HARNESS_SCRIPT: string = `(function () {
  if (window.__deskspawnFlowHarnessInstalled) return;
  window.__deskspawnFlowHarnessInstalled = true;

  var SHELL_SOURCE = 'deskspawn-shell';
  var HARNESS_SOURCE = 'deskspawn-flow-harness';
  var REQUEST_TYPE = 'flow-request';
  var RESULT_TYPE = 'flow-result';
  var LABEL_SELECTOR = 'button, a, [role="button"], [role="link"], input[type="submit"], input[type="button"]';
  var MAX_STEPS = 10;
  var MAX_ASSERTIONS = 10;
  var MAX_REMEMBERED_IDS = 20;
  var processedIds = [];
  var running = false;

  function rememberId(id) {
    if (processedIds.indexOf(id) !== -1) return false;
    processedIds.push(id);
    if (processedIds.length > MAX_REMEMBERED_IDS) processedIds.shift();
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
        if (!a.selector) return assertionResult(base, undefined, false);
        var actual = safeQueryAll(doc, a.selector).length;
        return assertionResult(base, actual, actual === Number(a.expected));
      }
      case 'text-contains': {
        if (!a.selector || a.expected === undefined || a.expected === null) {
          return assertionResult(base, undefined, false);
        }
        var el = safeQuery(doc, a.selector);
        var text = el ? (el.textContent || '') : '';
        return assertionResult(base, text, text.indexOf(String(a.expected)) !== -1);
      }
      case 'sum': {
        if (!a.selector) return assertionResult(base, undefined, false);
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
        var body = doc.body;
        var text = body && (body.innerText !== undefined ? body.innerText : body.textContent) || '';
        return assertionResult(base, text.trim(), text.trim().length > 0);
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

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.source !== SHELL_SOURCE || data.type !== REQUEST_TYPE) return;
    if (typeof data.id !== 'string') return;
    if (!Array.isArray(data.steps) || !Array.isArray(data.assertions)) return;
    if (data.steps.length > MAX_STEPS || data.assertions.length > MAX_ASSERTIONS) return;
    if (running || !rememberId(data.id)) return;
    running = true;

    var replyOrigin = typeof event.origin === 'string'
      && (event.origin.indexOf('http://') === 0 || event.origin.indexOf('https://') === 0)
      ? event.origin : '*';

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
            if (typeof el.click === 'function') {
              el.click();
            } else {
              el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
            }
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
        var result = evaluateAssertion(doc, assertion);
        for (var attempt = 1; attempt < 3 && !result.passed; attempt++) {
          await delay(150);
          result = evaluateAssertion(doc, assertion);
        }
        results.push(result);
        if (!result.passed) failures.push(assertion.label);
      }

      var errors = window.__deskspawn_errors;
      if (Array.isArray(errors)) {
        for (var k = Math.max(0, errors.length - 10); k < errors.length; k++) {
          notes.push(String(errors[k]));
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
    })(replyOrigin).then(function () { running = false; }, function () { running = false; });
  });
})();`;

const PLUGIN_FILE_CONTENT = `const FLOW_HARNESS_SCRIPT = ${JSON.stringify(FLOW_HARNESS_SCRIPT)};

export default function flowHarnessPlugin() {
  return {
    name: 'deskspawn-flow-harness',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = String(req.url || '').split('?')[0];
        if (pathname !== '${FLOW_HARNESS_URL}') return next();
        res.setHeader('Content-Type', 'text/javascript');
        res.setHeader('Cache-Control', 'no-store');
        res.end(FLOW_HARNESS_SCRIPT);
      });
    },
    transformIndexHtml(html) {
      const tag = '<script type="module" src="${FLOW_HARNESS_URL}"></script>';
      if (html.includes(tag) || !html.includes('</body>')) return html;
      return html.replace('</body>', tag + '\\n</body>');
    },
  };
}
`;

/**
 * Inject the serve-only flow harness plugin into a generated app's vite.config.ts.
 * The plugin file lives at the project root (not .deskspawn/) because exported
 * apps exclude .deskspawn/ and must keep a valid import in vite.config.ts.
 */
export function patchViteConfigForFlowHarness(projectDir: string): boolean {
  const viteConfigPath = path.join(projectDir, 'vite.config.ts');
  try {
    if (!fs.existsSync(viteConfigPath)) {
      console.warn('[flow-harness] vite.config.ts not found; skipping flow harness injection');
      return false;
    }

    const pluginPath = path.join(projectDir, FLOW_HARNESS_PLUGIN_FILE);
    if (!fs.existsSync(pluginPath) || fs.readFileSync(pluginPath, 'utf-8') !== PLUGIN_FILE_CONTENT) {
      fs.writeFileSync(pluginPath, PLUGIN_FILE_CONTENT, 'utf-8');
    }

    const content = fs.readFileSync(viteConfigPath, 'utf-8');
    if (content.includes(FLOW_HARNESS_MARKER)) return false;

    const anchor = /plugins:\s*\[/;
    if (!anchor.test(content)) {
      console.warn('[flow-harness] No plugins: [ anchor in vite.config.ts; skipping flow harness injection');
      return false;
    }

    const header = `// ${FLOW_HARNESS_MARKER}\nimport flowHarnessPlugin from './${FLOW_HARNESS_PLUGIN_FILE}';\n`;
    const patched = (header + content).replace(anchor, 'plugins: [flowHarnessPlugin(), ');
    fs.writeFileSync(viteConfigPath, patched, 'utf-8');
    return true;
  } catch (e) {
    console.warn('[flow-harness] Failed to patch vite.config.ts:', e);
    return false;
  }
}
