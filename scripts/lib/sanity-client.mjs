import { EXIT_CODES, redactSecrets } from './cli-utils.mjs';

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

export class SanityApiError extends Error {
  constructor({ message, statusCode, error, details, traceId, endpoint, warnings = [] }) {
    super(message);
    this.name = 'SanityApiError';
    this.statusCode = statusCode ?? null;
    this.code = error ?? null;
    this.details = details;
    this.traceId = traceId ?? null;
    this.endpoint = endpoint ?? null;
    this.warnings = warnings;
    this.exitCode = mapStatusToExitCode(statusCode);
  }
}

function mapStatusToExitCode(statusCode) {
  if (statusCode === 401 || statusCode === 403) return EXIT_CODES.CONFIG_ERROR;
  if (statusCode === 404) return EXIT_CODES.NOT_FOUND;
  if (statusCode === 409) return EXIT_CODES.CONFLICT;
  if (statusCode === 400 || statusCode === 422) return EXIT_CODES.INVALID_INPUT;
  return EXIT_CODES.API_ERROR;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getActionCategory(actionType) {
  if (typeof actionType !== 'string') return 'unknown';
  if (actionType.startsWith('sanity.action.document.version.')) return 'version';
  if (actionType.startsWith('sanity.action.document.')) return 'document';
  if (actionType.startsWith('sanity.action.release.')) return 'release';
  return 'other';
}

export function normalizePublishedId(id) {
  if (!id || typeof id !== 'string') return '';
  if (id.startsWith('drafts.')) return id.slice('drafts.'.length);
  if (id.startsWith('versions.')) {
    const parts = id.split('.');
    if (parts.length >= 3) return parts.slice(2).join('.');
  }
  return id;
}

export function toDraftId(id) {
  const pub = normalizePublishedId(id);
  return pub ? `drafts.${pub}` : '';
}

export function isValidDocumentId(id) {
  if (!id || typeof id !== 'string' || id.length > 128) return false;
  if (id.startsWith('-') || id.includes('..')) return false;
  return /^[a-zA-Z0-9._-]+$/.test(id);
}

/**
 * Lightweight zero-dependency Sanity Content Lake HTTP client.
 */
export class SanityClient {
  /**
   * @param {object} config
   * @param {string} config.projectId
   * @param {string} [config.dataset='production']
   * @param {string} [config.apiVersion='v2025-02-19']
   * @param {string} [config.token]
   * @param {boolean} [config.supportsActions]
   * @param {boolean} [config.supportsReleases]
   * @param {typeof fetch} [config.fetchImpl]
   * @param {(ms: number) => Promise<void>} [config.sleepImpl]
   * @param {number} [config.maxRetries=3]
   */
  constructor(config) {
    this.projectId = config.projectId;
    this.dataset = config.dataset || 'production';
    this.apiVersion = config.apiVersion || 'v2025-02-19';
    this.token = config.token || '';
    this.supportsActions = config.supportsActions ?? (this.apiVersion >= 'v2024-05-23');
    this.supportsReleases = config.supportsReleases ?? (this.apiVersion >= 'v2025-02-19');
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
    this.sleepImpl = config.sleepImpl ?? defaultSleep;
    this.maxRetries = config.maxRetries ?? 3;
    this.secrets = this.token ? [this.token] : [];
  }

  buildUrl(pathname, { useCdn = false, queryParams = {} } = {}) {
    const host = useCdn ? `${this.projectId}.apicdn.sanity.io` : `${this.projectId}.api.sanity.io`;
    const url = new URL(`https://${host}/${this.apiVersion}${pathname}`);
    for (const [k, v] of Object.entries(queryParams)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item !== undefined && item !== null) url.searchParams.append(k, String(item));
        }
      } else {
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  async request(pathname, { method = 'GET', useCdn = false, queryParams = {}, headers = {}, body } = {}) {
    const url = this.buildUrl(pathname, { useCdn, queryParams });
    const reqHeaders = { ...headers };
    if (this.token) {
      reqHeaders.Authorization = `Bearer ${this.token}`;
    }

    let attempt = 0;
    while (true) {
      let response;
      try {
        response = await this.fetchImpl(url, {
          method,
          headers: reqHeaders,
          body,
        });
      } catch (networkErr) {
        if (attempt < this.maxRetries) {
          attempt += 1;
          await this.sleepImpl(this.backoffMs(attempt));
          continue;
        }
        throw new SanityApiError({
          message: `Network error calling Sanity API (${pathname}): ${redactSecrets(networkErr?.message || networkErr, this.secrets)}`,
          statusCode: 0,
          error: 'NetworkError',
          endpoint: pathname,
        });
      }

      const warningHeader = response.headers?.get?.('x-sanity-warning');
      const warnings = warningHeader ? [warningHeader] : [];

      let parsedBody = null;
      const contentType = response.headers?.get?.('content-type') || '';
      const rawText = await response.text();
      if (rawText && (contentType.includes('application/json') || rawText.trim().startsWith('{'))) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = { rawText };
        }
      } else if (rawText) {
        parsedBody = { rawText };
      }

      if (response.ok) {
        return { data: parsedBody, warnings, statusCode: response.status };
      }

      if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < this.maxRetries) {
        attempt += 1;
        const retryAfter = Number(response.headers?.get?.('retry-after'));
        const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.backoffMs(attempt);
        await this.sleepImpl(delayMs);
        continue;
      }

      const errObj = parsedBody?.error && typeof parsedBody.error === 'object' ? parsedBody.error : null;
      const message =
        errObj?.description ||
        parsedBody?.message ||
        (typeof parsedBody?.error === 'string' ? parsedBody.error : null) ||
        `Sanity API request failed with HTTP ${response.status}`;
      const errorCode = errObj?.type || (typeof parsedBody?.error === 'string' ? parsedBody.error : null) || `HTTP_${response.status}`;
      const traceId = parsedBody?.traceId || errObj?.traceId || response.headers?.get?.('x-sanity-trace-id') || null;

      throw new SanityApiError({
        message: redactSecrets(message, this.secrets),
        statusCode: response.status,
        error: errorCode,
        details: errObj || parsedBody?.details || undefined,
        traceId,
        endpoint: pathname,
        warnings,
      });
    }
  }

  backoffMs(attempt) {
    const base = 250 * 2 ** (attempt - 1);
    const jitter = Math.floor(Math.random() * 100);
    return base + jitter;
  }

  /**
   * Executes a GROQ query via POST `/data/query/{dataset}`.
   * Note: `perspective`, `explain`, `tag`, and `resultSourceMap` are passed as URL query params
   * because the Sanity POST body only permits `query`, `params`, and `returnQuery`.
   */
  async query(groq, params = {}, options = {}) {
    if (!groq || typeof groq !== 'string') {
      const err = new Error('GROQ query string is required.');
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      throw err;
    }
    const perspective = options.perspective ?? 'published';
    const useCdn = Boolean(options.useCdn) && (perspective === 'published' || perspective === 'raw');
    const queryParams = {
      perspective,
      explain: options.explain,
      resultSourceMap: options.resultSourceMap,
      tag: options.tag,
    };

    const payload = {
      query: groq,
      ...(params && Object.keys(params).length > 0 ? { params } : {}),
      ...(options.returnQuery !== undefined ? { returnQuery: Boolean(options.returnQuery) } : {}),
    };

    const { data, warnings } = await this.request(`/data/query/${encodeURIComponent(this.dataset)}`, {
      method: 'POST',
      useCdn,
      queryParams,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    return {
      result: data?.result,
      ms: data?.ms ?? null,
      query: data?.query ?? groq,
      explain: data?.explain,
      warnings,
    };
  }

  /**
   * Executes low-level Mutations API (`POST /data/mutate/{dataset}`).
   */
  async mutate(mutations, options = {}) {
    this.ensureWriteToken();
    if (!Array.isArray(mutations) || mutations.length === 0) {
      const err = new Error('mutations must be a non-empty array.');
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      throw err;
    }

    const queryParams = {
      returnIds: options.returnIds ?? true,
      returnDocuments: options.returnDocuments ?? false,
      dryRun: options.dryRun ? true : undefined,
      visibility: options.visibility ?? 'sync',
      skipCrossDatasetReferenceValidation: options.skipCrossDatasetReferenceValidation ? true : undefined,
    };

    const body = {
      mutations,
      ...(options.transactionId ? { transactionId: options.transactionId } : {}),
    };

    const { data, warnings } = await this.request(`/data/mutate/${encodeURIComponent(this.dataset)}`, {
      method: 'POST',
      queryParams,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    return { ...data, warnings };
  }

  /**
   * Executes Sanity Actions API (`POST /data/actions/{dataset}`).
   * Enforces Sanity's constraint that document, version, and release actions cannot be mixed.
   */
  async actions(actionsList, options = {}) {
    this.ensureWriteToken();
    if (!this.supportsActions) {
      const err = new Error(`Actions API requires API version v2024-05-23 or newer (configured: ${this.apiVersion}).`);
      err.exitCode = EXIT_CODES.CONFIG_ERROR;
      throw err;
    }
    if (!Array.isArray(actionsList) || actionsList.length === 0) {
      const err = new Error('actions must be a non-empty array.');
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      throw err;
    }

    const categories = new Set(actionsList.map((a) => getActionCategory(a?.actionType)));
    if (categories.size > 1) {
      const err = new Error(`Sanity Actions API forbids mixing action categories in one transaction (${[...categories].join(', ')}).`);
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      throw err;
    }

    const body = {
      actions: actionsList,
      ...(options.dryRun !== undefined ? { dryRun: Boolean(options.dryRun) } : {}),
      ...(options.visibility ? { visibility: options.visibility } : { visibility: 'sync' }),
      ...(options.transactionId ? { transactionId: options.transactionId } : {}),
      ...(options.skipCrossDatasetReferenceValidation !== undefined
        ? { skipCrossDatasetReferenceValidation: Boolean(options.skipCrossDatasetReferenceValidation) }
        : {}),
    };

    const { data, warnings } = await this.request(`/data/actions/${encodeURIComponent(this.dataset)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    return { ...data, warnings };
  }

  /**
   * Uploads binary image bytes to `/assets/images/{dataset}`.
   */
  async uploadImageBuffer(buffer, options = {}) {
    this.ensureWriteToken();
    if (!buffer || buffer.length === 0) {
      const err = new Error('Image buffer is empty.');
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      throw err;
    }
    const contentType = options.contentType || 'image/png';
    const queryParams = {
      filename: options.filename,
      title: options.title,
      description: options.description,
      label: options.label,
      creditLine: options.creditLine,
      sourceName: options.sourceName,
      sourceId: options.sourceName ? options.sourceId : undefined,
      sourceUrl: options.sourceName ? options.sourceUrl : undefined,
      meta: options.meta,
    };

    const { data, warnings } = await this.request(`/assets/images/${encodeURIComponent(this.dataset)}`, {
      method: 'POST',
      queryParams,
      headers: { 'Content-Type': contentType },
      body: buffer,
    });

    return { document: data?.document, warnings };
  }

  /**
   * Uploads an image from a public HTTPS URL via `/assets/images/{dataset}/from-url`.
   */
  async uploadImageFromUrl(imageUrl, options = {}) {
    this.ensureWriteToken();
    let parsed;
    try {
      parsed = new URL(imageUrl);
    } catch {
      const err = new Error(`Invalid image URL: ${imageUrl}`);
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      throw err;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      const err = new Error(`Unsupported URL protocol "${parsed.protocol}" for asset upload; use https://.`);
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      throw err;
    }

    const body = {
      url: imageUrl,
      ...(options.filename ? { filename: options.filename } : {}),
    };

    const { data, warnings } = await this.request(`/assets/images/${encodeURIComponent(this.dataset)}/from-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    return { document: data?.document, warnings };
  }

  async getDocumentVersionsById(id) {
    const publishedId = normalizePublishedId(id);
    const draftId = toDraftId(publishedId);
    const res = await this.query(
      `{
        "published": *[_id == $publishedId][0],
        "draft": *[_id == $draftId][0]
      }`,
      { publishedId, draftId },
      { perspective: 'raw' }
    );
    return {
      publishedId,
      draftId,
      published: res.result?.published ?? null,
      draft: res.result?.draft ?? null,
    };
  }

  async createDraftDocument({ publishedId, document, mode = 'auto', dryRun = false, ifExists = 'fail' }) {
    const cleanPublishedId = normalizePublishedId(publishedId);
    const draftId = toDraftId(cleanPublishedId);
    const draftDoc = {
      ...document,
      _id: draftId,
    };
    const useActions = mode === 'actions' || (mode === 'auto' && this.supportsActions);
    if (useActions) {
      return this.actions(
        [
          {
            actionType: 'sanity.action.document.create',
            publishedId: cleanPublishedId,
            ifExists,
            document: draftDoc,
          },
        ],
        { dryRun, visibility: 'sync' }
      );
    }
    const mutation = ifExists === 'ignore' ? { createIfNotExists: draftDoc } : { create: draftDoc };
    return this.mutate([mutation], { dryRun, returnDocuments: true, visibility: 'sync' });
  }

  async editDraftDocument({ publishedId, versionId, patch, mode = 'auto', dryRun = false, ifRevisionID }) {
    const cleanPublishedId = normalizePublishedId(publishedId);
    const targetVersionId = versionId || toDraftId(cleanPublishedId);
    const useActions = mode === 'actions' || (mode === 'auto' && this.supportsActions);
    if (useActions) {
      return this.actions(
        [
          {
            actionType: 'sanity.action.document.edit',
            publishedId: cleanPublishedId,
            versionId: targetVersionId,
            patch,
          },
        ],
        { dryRun, visibility: 'sync' }
      );
    }
    return this.mutate(
      [
        {
          patch: {
            id: targetVersionId,
            ...(ifRevisionID ? { ifRevisionID } : {}),
            ...patch,
          },
        },
      ],
      { dryRun, returnDocuments: true, visibility: 'sync' }
    );
  }

  async publishDocument({ publishedId, versionId, ifVersionRevisionId, ifPublishedRevisionId, dryRun = false }) {
    const cleanPublishedId = normalizePublishedId(publishedId);
    const sourceVersionId = versionId || toDraftId(cleanPublishedId);
    return this.actions(
      [
        {
          actionType: 'sanity.action.document.publish',
          publishedId: cleanPublishedId,
          versionId: sourceVersionId,
          ...(ifVersionRevisionId ? { ifVersionRevisionId } : {}),
          ...(ifPublishedRevisionId ? { ifPublishedRevisionId } : {}),
        },
      ],
      { dryRun, visibility: 'sync' }
    );
  }

  async unpublishDocument({ publishedId, versionId, dryRun = false }) {
    const cleanPublishedId = normalizePublishedId(publishedId);
    const targetVersionId = versionId || toDraftId(cleanPublishedId);
    return this.actions(
      [
        {
          actionType: 'sanity.action.document.unpublish',
          publishedId: cleanPublishedId,
          versionId: targetVersionId,
        },
      ],
      { dryRun, visibility: 'sync' }
    );
  }

  /**
   * Schedules a draft document via Sanity Content Releases (requires v2025-02-19+ and plan support).
   * Executes three separate transactions because release, version, and document actions cannot be mixed.
   */
  async scheduleDraftViaRelease({ releaseId, publishedId, baseId, publishAt, title, description, ifBaseRevisionId, dryRun = false }) {
    if (!this.supportsReleases) {
      const err = new Error(`Scheduled Content Releases require API version v2025-02-19 or newer (configured: ${this.apiVersion}).`);
      err.exitCode = EXIT_CODES.CONFIG_ERROR;
      throw err;
    }
    const cleanPublishedId = normalizePublishedId(publishedId);
    const sourceId = baseId || toDraftId(cleanPublishedId);
    const versionId = `versions.${releaseId}.${cleanPublishedId}`;

    const releaseRes = await this.actions(
      [
        {
          actionType: 'sanity.action.release.create',
          releaseId,
          metadata: {
            title: title || `Scheduled publish: ${cleanPublishedId}`,
            ...(description ? { description } : {}),
            releaseType: 'scheduled',
            intendedPublishAt: publishAt,
          },
        },
      ],
      { dryRun, visibility: 'sync' }
    );

    const versionRes = await this.actions(
      [
        {
          actionType: 'sanity.action.document.version.create',
          publishedId: cleanPublishedId,
          versionId,
          baseId: sourceId,
          ...(ifBaseRevisionId ? { ifBaseRevisionId } : {}),
        },
      ],
      { dryRun, visibility: 'sync' }
    );

    const scheduleRes = await this.actions(
      [
        {
          actionType: 'sanity.action.release.schedule',
          releaseId,
          publishAt,
        },
      ],
      { dryRun, visibility: 'sync' }
    );

    return {
      releaseId,
      versionId,
      publishAt,
      transactions: {
        createRelease: releaseRes.transactionId ?? null,
        createVersion: versionRes.transactionId ?? null,
        scheduleRelease: scheduleRes.transactionId ?? null,
      },
    };
  }

  ensureWriteToken() {
    if (!this.token) {
      const err = new Error('SANITY_TOKEN is required for write and asset operations.');
      err.exitCode = EXIT_CODES.CONFIG_ERROR;
      throw err;
    }
  }
}
