import fs from 'node:fs';
import path from 'node:path';

export const EXIT_CODES = Object.freeze({
  OK: 0,
  INVALID_INPUT: 2,
  CONFIG_ERROR: 3,
  NOT_FOUND: 4,
  CONFLICT: 5,
  API_ERROR: 6,
});

/**
 * Redacts sensitive token values from strings before logging or printing errors.
 * @param {unknown} value
 * @param {string[]} [secrets]
 * @returns {string}
 */
export function redactSecrets(value, secrets = []) {
  let text = typeof value === 'string' ? value : String(value ?? '');
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  text = text.replace(/\bsk(?=[A-Za-z0-9_-]{28,}\b)(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{28,}\b/g, '[REDACTED_SANITY_TOKEN]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED]');
  return text;
}

/**
 * Parses CLI flags into `{ flags, positional }`.
 * Supports `--key value`, `--key=value`, `--flag` (boolean true), `--no-flag` (boolean false).
 * @param {string[]} argv
 * @param {{ booleanFlags?: string[], arrayFlags?: string[] }} [spec]
 */
export function parseCliArgs(argv, spec = {}) {
  const booleanFlags = new Set(spec.booleanFlags ?? ['help', 'dry-run', 'confirm', 'verify-remote', 'check-remote', 'strict', 'dedupe', 'use-canonical-schema', 'unpublish', 'stdin', 'pretty']);
  const arrayFlags = new Set(spec.arrayFlags ?? []);
  const flags = {};
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }

    const eqIdx = arg.indexOf('=');
    if (eqIdx !== -1) {
      const key = arg.slice(2, eqIdx);
      const val = arg.slice(eqIdx + 1);
      assignFlag(flags, key, val, arrayFlags);
      continue;
    }

    const key = arg.slice(2);
    if (key.startsWith('no-') && booleanFlags.has(key.slice(3))) {
      flags[key.slice(3)] = false;
      continue;
    }
    if (booleanFlags.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || (next.startsWith('--') && next !== '--')) {
      throw new CliUsageError(`Flag --${key} requires a value.`);
    }
    assignFlag(flags, key, next, arrayFlags);
    i += 1;
  }

  return { flags, positional };
}

function assignFlag(flags, key, value, arrayFlags) {
  if (arrayFlags.has(key)) {
    if (!Array.isArray(flags[key])) {
      flags[key] = [];
    }
    flags[key].push(value);
  } else {
    flags[key] = value;
  }
}

export class CliUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliUsageError';
    this.exitCode = EXIT_CODES.INVALID_INPUT;
  }
}

/**
 * Reads JSON payload from `--input <path>` (or `-` / stdin if `useStdin` is true).
 * @param {string | undefined} inputPath
 * @param {boolean} [useStdin]
 * @returns {Promise<unknown>}
 */
export async function readJsonInput(inputPath, useStdin = false) {
  let raw;
  if (inputPath && inputPath !== '-') {
    const resolved = path.resolve(inputPath);
    if (!fs.existsSync(resolved)) {
      const err = new Error(`Input file not found: ${resolved}`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    raw = fs.readFileSync(resolved, 'utf8');
  } else if (inputPath === '-' || useStdin || !process.stdin.isTTY) {
    raw = await readStdinText();
  } else {
    throw new CliUsageError('Provide --input <file.json> or pipe JSON via stdin (--stdin).');
  }

  if (!raw.trim()) {
    throw new CliUsageError('Input JSON payload is empty.');
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new CliUsageError(`Invalid JSON input: ${error.message}`);
  }
}

export function readStdinText() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(chunks.join('')));
    process.stdin.on('error', reject);
  });
}

export function emitJson(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

export function logDiagnostic(level, message, secrets = []) {
  const clean = redactSecrets(message, secrets);
  process.stderr.write(`[${level}] ${clean}\n`);
}

/**
 * Formats and emits structured error JSON to stdout, plus summary to stderr.
 * @param {unknown} err
 * @param {string[]} [secrets]
 * @returns {number} exit code
 */
export function handleCliError(err, secrets = []) {
  const exitCode = Number.isInteger(err?.exitCode) ? err.exitCode : mapErrorToExitCode(err);
  const payload = {
    ok: false,
    error: {
      name: err?.name || 'Error',
      message: redactSecrets(err?.message || String(err), secrets),
      code: err?.code || null,
      statusCode: err?.statusCode || null,
      traceId: err?.traceId || null,
      details: err?.details ? sanitizeDetails(err.details, secrets) : undefined,
      hint: err?.hint || undefined,
    },
    exitCode,
  };
  emitJson(payload);
  logDiagnostic('ERROR', payload.error.message, secrets);
  return exitCode;
}

function sanitizeDetails(details, secrets) {
  try {
    return JSON.parse(redactSecrets(JSON.stringify(details), secrets));
  } catch {
    return undefined;
  }
}

function mapErrorToExitCode(err) {
  if (err?.statusCode === 401 || err?.statusCode === 403) return EXIT_CODES.CONFIG_ERROR;
  if (err?.statusCode === 404) return EXIT_CODES.NOT_FOUND;
  if (err?.statusCode === 409) return EXIT_CODES.CONFLICT;
  if (err?.statusCode >= 400) return EXIT_CODES.API_ERROR;
  return 1;
}
