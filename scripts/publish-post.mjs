#!/usr/bin/env node
import { CliUsageError, EXIT_CODES, emitJson, handleCliError, logDiagnostic, parseCliArgs } from './lib/cli-utils.mjs';
import { requireValidSanityConfig } from './lib/config.mjs';
import { validateBlogContent } from './lib/content-validator.mjs';
import { slugify } from './lib/portable-text.mjs';
import { SanityClient, normalizePublishedId } from './lib/sanity-client.mjs';

const HELP = `Usage: node scripts/publish-post.mjs [OPTIONS]

Publishes, unpublishes, or schedules a Sanity blog post.
Safety rule: Requires explicit --confirm authorization. Preserves drafts if publishing fails.

Target options (choose one):
  --id ID                 Document _id (published or drafts.<id>)
  --slug SLUG             Find unique document by slug.current
  --type TYPE             Document _type when resolving by --slug (default: post)

Action options:
  --confirm               REQUIRED explicit user authorization flag
  --unpublish             Unpublish live document back to draft-only state
  --schedule ISO_UTC      Schedule publication via Content Releases (v2025-02-19+, e.g. 2026-12-30T09:00:00Z)
  --release-id ID         Optional custom release ID for --schedule
  --release-title TEXT    Optional release display title for --schedule
  --publish-references    Also publish draft-only referenced author/category/tag docs first
  --skip-validation       Skip pre-publish content validation (not recommended)
  --dry-run               Validate and preview publish/schedule actions without mutating
  --env-file PATH         Optional .env path
  -h, --help              Show this help message
`;

function extractDocReferenceIds(doc) {
  const refs = new Set();
  const scan = (val) => {
    if (!val || typeof val !== 'object') return;
    if (Array.isArray(val)) {
      for (const item of val) scan(item);
      return;
    }
    if (val._type === 'reference' && typeof val._ref === 'string' && !val._ref.startsWith('image-')) {
      refs.add(val._ref);
      return;
    }
    for (const child of Object.values(val)) scan(child);
  };
  scan(doc);
  return [...refs];
}

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help', 'confirm', 'unpublish', 'publish-references', 'skip-validation', 'dry-run'],
  });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  if (!flags.id && !flags.slug) {
    throw new CliUsageError('Specify --id ID or --slug SLUG to select the post to publish.');
  }

  const dryRun = Boolean(flags['dry-run']);
  if (!flags.confirm && !dryRun) {
    const err = new Error('Publishing, unpublishing, or scheduling requires explicit user authorization (--confirm). Draft was left untouched.');
    err.exitCode = EXIT_CODES.INVALID_INPUT;
    err.hint = 'Only pass --confirm after the user explicitly instructs you to publish or schedule this post.';
    throw err;
  }

  const { config } = requireValidSanityConfig({ envFile: flags['env-file'] });
  const client = new SanityClient(config);
  const secrets = [config.token];

  let publishedId = flags.id ? normalizePublishedId(flags.id) : null;
  if (!publishedId && flags.slug) {
    const docType = flags.type || 'post';
    const res = await client.query(
      '*[_type == $docType && slug.current == $slug]{ _id }',
      { docType, slug: flags.slug },
      { perspective: 'raw' }
    );
    const baseIds = [...new Set((res.result || []).map((d) => normalizePublishedId(d._id)))];
    if (baseIds.length === 0) {
      const err = new Error(`No "${docType}" found with slug "${flags.slug}".`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    if (baseIds.length > 1) {
      const err = new Error(`Slug "${flags.slug}" matches multiple documents (${baseIds.join(', ')}); pass --id.`);
      err.exitCode = EXIT_CODES.CONFLICT;
      throw err;
    }
    publishedId = baseIds[0];
  }

  const versions = await client.getDocumentVersionsById(publishedId);

  if (flags.unpublish) {
    if (!versions.published) {
      const err = new Error(`Document "${publishedId}" is not currently published.`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    if (dryRun) {
      emitJson({ ok: true, dryRun: true, action: 'unpublish', publishedId, draftId: versions.draftId });
      return;
    }
    const unpubRes = await client.unpublishDocument({ publishedId, versionId: versions.draftId });
    const after = await client.getDocumentVersionsById(publishedId);
    emitJson({
      ok: true,
      status: 'draft',
      action: 'unpublished',
      publishedId,
      draftId: versions.draftId,
      transactionId: unpubRes?.transactionId ?? null,
      verification: {
        publishedRemoved: !after.published,
        draftPreserved: Boolean(after.draft),
      },
    });
    return;
  }

  const draft = versions.draft;
  if (!draft) {
    const err = new Error(
      versions.published
        ? `Document "${publishedId}" is already published and has no pending draft changes.`
        : `Draft "${versions.draftId}" does not exist.`
    );
    err.exitCode = EXIT_CODES.NOT_FOUND;
    throw err;
  }

  if (!flags['skip-validation']) {
    const val = validateBlogContent({
      title: draft.title || draft.headline || draft.name,
      slug: draft.slug?.current,
      excerpt: draft.excerpt || draft.summary || draft.description,
      body: draft.body || draft.content || draft.articleBody,
      mainImage: draft.mainImage || draft.heroImage || draft.coverImage,
      seo: draft.seo,
    }, { minWords: 50 });
    if (!val.valid) {
      const err = new Error('Pre-publish quality validation failed; draft preserved without publishing.');
      err.exitCode = EXIT_CODES.INVALID_INPUT;
      err.details = val;
      throw err;
    }
  }

  // Check referenced taxonomy documents (strong references require published target)
  const refIds = extractDocReferenceIds(draft);
  const publishedReferences = [];
  if (refIds.length > 0) {
    const normalizedRefs = [...new Set(refIds.map((r) => normalizePublishedId(r)))];
    const refRes = await client.query(
      `*[_id in $allIds]{ _id }`,
      { allIds: [...normalizedRefs, ...normalizedRefs.map((r) => `drafts.${r}`)] },
      { perspective: 'raw' }
    );
    const existingSet = new Set((refRes.result || []).map((d) => d._id));
    for (const refPub of normalizedRefs) {
      const hasPub = existingSet.has(refPub);
      const hasDraft = existingSet.has(`drafts.${refPub}`);
      if (!hasPub && hasDraft) {
        if (flags['publish-references'] && !dryRun) {
          logDiagnostic('INFO', `Publishing referenced draft document drafts.${refPub} before publishing post...`, secrets);
          await client.publishDocument({ publishedId: refPub, versionId: `drafts.${refPub}` });
          publishedReferences.push(refPub);
        } else if (!flags['publish-references']) {
          const err = new Error(
            `Draft references unpublished document "drafts.${refPub}". Sanity strong references require referenced documents to be published first (pass --publish-references or publish it first).`
          );
          err.exitCode = EXIT_CODES.CONFLICT;
          throw err;
        }
      }
    }
  }

  // Scheduled publication via Content Releases
  if (flags.schedule) {
    const parsedTime = Date.parse(flags.schedule);
    if (Number.isNaN(parsedTime)) {
      throw new CliUsageError(`Invalid --schedule ISO timestamp "${flags.schedule}". Example: 2026-12-30T09:00:00.000Z`);
    }
    const publishAt = new Date(parsedTime).toISOString();
    const releaseId = flags['release-id'] || slugify(`rel-${publishedId}-${publishAt.slice(0, 10)}`, 60);

    if (dryRun) {
      emitJson({
        ok: true,
        dryRun: true,
        action: 'schedule-release',
        publishedId,
        draftId: draft._id,
        releaseId,
        publishAt,
      });
      return;
    }

    logDiagnostic('INFO', `Scheduling ${publishedId} via Content Release "${releaseId}" for ${publishAt}...`, secrets);
    const schedRes = await client.scheduleDraftViaRelease({
      releaseId,
      publishedId,
      baseId: draft._id,
      publishAt,
      title: flags['release-title'] || `Scheduled: ${draft.title || publishedId}`,
      ifBaseRevisionId: draft._rev,
    });

    const releaseCheck = await client.query(
      '*[_id == $relDocId][0]{ _id, state, metadata }',
      { relDocId: `_.releases.${releaseId}` },
      { perspective: 'raw' }
    );

    emitJson({
      ok: true,
      status: 'scheduled',
      publishedId,
      draftId: draft._id,
      releaseId,
      publishAt,
      transactions: schedRes.transactions,
      publishedReferences,
      verification: {
        releaseCreated: Boolean(releaseCheck.result?._id),
        releaseState: releaseCheck.result?.state || null,
      },
    });
    return;
  }

  if (dryRun) {
    emitJson({
      ok: true,
      dryRun: true,
      action: 'publish',
      publishedId,
      versionId: draft._id,
      ifVersionRevisionId: draft._rev,
      ifPublishedRevisionId: versions.published?._rev || null,
    });
    return;
  }

  logDiagnostic('INFO', `Publishing ${draft._id} -> ${publishedId}...`, secrets);
  const pubRes = await client.publishDocument({
    publishedId,
    versionId: draft._id,
    ifVersionRevisionId: draft._rev,
    ifPublishedRevisionId: versions.published?._rev,
  });

  // Read-back verification in published perspective
  const afterRes = await client.query(
    '*[_id == $publishedId][0]{ _id, _type, _rev, title, "slug": slug.current, publishedAt }',
    { publishedId },
    { perspective: 'published' }
  );

  if (!afterRes.result?._id) {
    const err = new Error(`Publish request returned (${pubRes?.transactionId || 'no txId'}) but document "${publishedId}" was not visible in published perspective.`);
    err.exitCode = EXIT_CODES.API_ERROR;
    throw err;
  }

  emitJson({
    ok: true,
    status: 'published',
    publishedId,
    transactionId: pubRes?.transactionId ?? null,
    publishedReferences,
    verification: {
      verifiedPublished: true,
      _id: afterRes.result._id,
      _rev: afterRes.result._rev,
      title: afterRes.result.title,
      slug: afterRes.result.slug,
    },
    warnings: pubRes?.warnings ?? [],
  });
}

main().catch((err) => {
  process.exitCode = handleCliError(err);
});
