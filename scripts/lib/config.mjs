import fs from 'node:fs';
import path from 'node:path';
import { EXIT_CODES } from './cli-utils.mjs';

export const PROJECT_ID_REGEX = /^[a-z0-9]{5,16}$/;
export const DATASET_REGEX = /^(?:[a-z0-9]|[a-z0-9][a-z0-9_-]{0,62}[a-z0-9])$/;
export const API_VERSION_DATE_REGEX = /^v?(\d{4}-\d{2}-\d{2})$/;
export const DEFAULT_API_VERSION = 'v2025-02-19';
export const DEFAULT_DATASET = 'production';

/**
 * Parses a `.env` file into key/value pairs without mutating `process.env`.
 * Handles quoted values, export prefixes, and inline comments on unquoted values.
 * @param {string} raw
 * @returns {Record<string, string>}
 */
export function parseDotEnv(raw) {
  const result = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = normalized.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = normalized.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let val = normalized.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    } else {
      const commentIdx = val.indexOf(' #');
      if (commentIdx !== -1) val = val.slice(0, commentIdx).trim();
    }
    result[key] = val;
  }
  return result;
}

/**
 * Normalizes a Sanity API version into `vYYYY-MM-DD`.
 * Accepts `YYYY-MM-DD` or `vYYYY-MM-DD`.
 * @param {string | undefined} raw
 */
export function normalizeApiVersion(raw) {
  const candidate = (raw ?? DEFAULT_API_VERSION).trim();
  const match = candidate.match(API_VERSION_DATE_REGEX);
  if (!match) {
    return { valid: false, normalized: null, date: null, reason: 'API version must match YYYY-MM-DD or vYYYY-MM-DD (for example v2025-02-19).' };
  }
  const dateStr = match[1];
  const parsed = Date.parse(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed)) {
    return { valid: false, normalized: null, date: null, reason: `Invalid calendar date in SANITY_API_VERSION: ${dateStr}` };
  }
  return {
    valid: true,
    normalized: `v${dateStr}`,
    date: dateStr,
    supportsActions: dateStr >= '2024-05-23',
    supportsReleases: dateStr >= '2025-02-19',
  };
}

/**
 * Loads environment variables from `env` + optional `.env` file, validates Sanity config,
 * and returns a sanitized summary plus the raw config object (token never printed by summary helpers).
 * @param {{ env?: Record<string, string | undefined>, envFile?: string, cwd?: string, requireToken?: boolean }} [options]
 */
export function loadSanityConfig(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const baseEnv = options.env ?? process.env;
  const requireToken = options.requireToken ?? true;

  const envPath = options.envFile
    ? path.resolve(cwd, options.envFile)
    : path.resolve(cwd, '.env');

  let dotEnvValues = {};
  let envFileLoaded = null;
  if (fs.existsSync(envPath)) {
    dotEnvValues = parseDotEnv(fs.readFileSync(envPath, 'utf8'));
    envFileLoaded = envPath;
  }

  const getVar = (name) => {
    const val = baseEnv[name] !== undefined && baseEnv[name] !== '' ? baseEnv[name] : dotEnvValues[name];
    return typeof val === 'string' ? val.trim() : '';
  };

  const projectId = getVar('SANITY_PROJECT_ID');
  const dataset = getVar('SANITY_DATASET') || DEFAULT_DATASET;
  const rawApiVersion = getVar('SANITY_API_VERSION') || DEFAULT_API_VERSION;
  const token = getVar('SANITY_TOKEN') || getVar('SANITY_API_TOKEN');
  const studioDir = getVar('SANITY_STUDIO_DIR') || null;
  const blogBaseUrl = getVar('BLOG_BASE_URL') || null;
  const openAiApiKey = getVar('OPENAI_API_KEY') || null;
  const geminiApiKey = getVar('GEMINI_API_KEY') || null;

  const errors = [];
  const warnings = [];

  if (!projectId) {
    errors.push({ field: 'SANITY_PROJECT_ID', message: 'SANITY_PROJECT_ID is required.' });
  } else if (!PROJECT_ID_REGEX.test(projectId)) {
    errors.push({
      field: 'SANITY_PROJECT_ID',
      message: `Invalid SANITY_PROJECT_ID "${projectId}". Expected 5-16 lowercase alphanumeric characters (^[a-z0-9]{5,16}$).`,
    });
  }

  if (!DATASET_REGEX.test(dataset)) {
    errors.push({
      field: 'SANITY_DATASET',
      message: `Invalid SANITY_DATASET "${dataset}". Must be 1-64 lowercase letters, digits, hyphens, or underscores, starting and ending with [a-z0-9].`,
    });
  }

  const versionInfo = normalizeApiVersion(rawApiVersion);
  if (!versionInfo.valid) {
    errors.push({ field: 'SANITY_API_VERSION', message: versionInfo.reason });
  } else if (!versionInfo.supportsActions) {
    warnings.push(`SANITY_API_VERSION ${versionInfo.normalized} is older than v2024-05-23; Actions API is unavailable and writes will require --mode mutate.`);
  } else if (!versionInfo.supportsReleases) {
    warnings.push(`SANITY_API_VERSION ${versionInfo.normalized} is older than v2025-02-19; Content Releases and scheduled publishing are unavailable.`);
  }

  if (requireToken && !token) {
    errors.push({
      field: 'SANITY_TOKEN',
      message: 'SANITY_TOKEN is required (set SANITY_TOKEN in environment or .env with Editor permissions for writes).',
    });
  } else if (token && /\s/.test(token)) {
    errors.push({
      field: 'SANITY_TOKEN',
      message: 'SANITY_TOKEN contains whitespace, which is invalid.',
    });
  } else if (token && token.length < 16) {
    warnings.push('SANITY_TOKEN looks unusually short; verify that a complete Sanity API token was supplied.');
  }

  if (blogBaseUrl && !/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(blogBaseUrl)) {
    errors.push({
      field: 'BLOG_BASE_URL',
      message: `BLOG_BASE_URL "${blogBaseUrl}" must be a valid http:// or https:// base URL.`,
    });
  }

  const config = {
    projectId,
    dataset,
    apiVersion: versionInfo.normalized || rawApiVersion,
    apiVersionDate: versionInfo.date,
    supportsActions: Boolean(versionInfo.supportsActions),
    supportsReleases: Boolean(versionInfo.supportsReleases),
    token,
    studioDir,
    blogBaseUrl: blogBaseUrl ? blogBaseUrl.replace(/\/+$/, '') : null,
    imageProviders: {
      openaiConfigured: Boolean(openAiApiKey),
      geminiConfigured: Boolean(geminiApiKey),
    },
    openAiApiKey,
    geminiApiKey,
    envFileLoaded,
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    config,
    safeSummary: {
      projectId: config.projectId || null,
      dataset: config.dataset,
      apiVersion: config.apiVersion,
      supportsActions: config.supportsActions,
      supportsReleases: config.supportsReleases,
      tokenConfigured: Boolean(config.token),
      tokenFingerprint: config.token ? `len:${config.token.length}` : null,
      studioDir: config.studioDir,
      blogBaseUrl: config.blogBaseUrl,
      imageProviders: config.imageProviders,
      envFileLoaded: config.envFileLoaded,
    },
  };
}

/**
 * Loads config and throws a structured ConfigError if invalid.
 */
export function requireValidSanityConfig(options = {}) {
  const result = loadSanityConfig(options);
  if (!result.valid) {
    const err = new Error(result.errors.map((e) => `${e.field}: ${e.message}`).join(' | '));
    err.name = 'ConfigError';
    err.exitCode = EXIT_CODES.CONFIG_ERROR;
    err.details = { errors: result.errors, warnings: result.warnings };
    err.hint = 'Set SANITY_PROJECT_ID, SANITY_DATASET, SANITY_API_VERSION, and SANITY_TOKEN in your environment or .env file.';
    throw err;
  }
  return result;
}
