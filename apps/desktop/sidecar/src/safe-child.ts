import { spawn } from 'node:child_process';

const ALLOWED_ENV_KEYS = [
  'PATH', 'Path', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR',
  'APPDATA', 'LOCALAPPDATA', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  'XDG_CONFIG_HOME', 'LANG', 'LC_ALL', 'ComSpec', 'COMSPEC',
  'PATHEXT', 'NUMBER_OF_PROCESSORS', 'OS', 'SHELL',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy',
  'BUN_INSTALL', 'USERNAME',
] as const;

const SECRET_KEY_RE = /TOKEN|KEY|SECRET|PASSWORD|AUTH|CREDENTIAL/i;

export function safeChildEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ALLOWED_ENV_KEYS) {
    if (SECRET_KEY_RE.test(key)) continue;
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (SECRET_KEY_RE.test(key)) continue;
    env[key] = value;
  }
  return env;
}

export interface SpawnCaptureOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
}

export function spawnCapture(
  bunPath: string,
  args: string[],
  options: SpawnCaptureOptions,
): Promise<string | null> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn> | null = null;
    let stdout = '';
    let bytes = 0;
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const kill = () => {
      try { child?.kill('SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => {
      kill();
      finish(null);
    }, timeoutMs);
    try {
      child = spawn(bunPath, args, {
        cwd: options.cwd,
        env: safeChildEnv(options.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      finish(null);
      return;
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        kill();
        finish(null);
        return;
      }
      stdout += chunk.toString();
    });
    child.stderr?.on('data', () => undefined);
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code === 0 ? stdout.trim() : null));
  });
}
