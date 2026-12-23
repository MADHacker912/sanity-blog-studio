#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { runProjectInspection } from './inspect-project.mjs';
import { CliUsageError, EXIT_CODES, emitJson, handleCliError, logDiagnostic, parseCliArgs, readJsonInput } from './lib/cli-utils.mjs';
import { requireValidSanityConfig } from './lib/config.mjs';
import { extractReferencedIds, validateBlogContent } from './lib/content-validator.mjs';
import { extractTableOfContents, markdownToPortableText, slugify } from './lib/portable-text.mjs';
import { SanityClient, normalizePublishedId, toDraftId } from './lib/sanity-client.mjs';
import { buildCanonicalSchemaProfile, mapCanonicalPostToSchema } from './lib/schema-mapper.mjs';

const HELP = `Usage: node scripts/create-post.mjs [OPTIONS]

Creates a validated blog draft in Sanity Content Lake and verifies the saved document by reading it back.
Defaults to draft mode (drafts.<publishedId>). Publishing requires scripts/publish-post.mjs --confirm.

Options:
  --input PATH                Path to blog bundle JSON (or "-" / --stdin)
  --markdown PATH             Optional Markdown body file (combined with --title, etc.)
  --title TEXT                Post title (overrides bundle title)
  --slug SLUG                 Post slug (overrides bundle slug)
  --id PUBLISHED_ID           Explicit Sanity document ID (default: post-<slug>)
  --schema-profile PATH       Path to SchemaProfile JSON from inspect-project.mjs
  --use-canonical-schema      Opt into canonical schemas/*.ts mapping if project has no schema yet
  --mode MODE                 auto | actions | mutate (default: auto)
  --if-exists POLICY          fail | update (default: fail)
  --skip-remote-asset-check   Skip checking uploaded asset IDs exist before writing
  --dry-run                   Validate, map, and output exact Sanity payload without mutating
  --env-file PATH             Optional .env path
  -h, --help                  Show this help message
`;

async function resolveOrCreateTaxonomies(client, bundle, profile, { dryRun, mode }) {
  const resolved = {
    authorRef: bundle.authorRef || null,
    categoryRefs: Array.isArray(bundle.categoryRefs) ? [...bundle.categoryRefs] : [],
    tagRefs: Array.isArray(bundle.tagRefs) ? [...bundle.tagRefs] : [],
    createdTaxonomies: [],
  };

  if (!resolved.authorRef && bundle.author) {
    const authorType = profile.authorType || 'author';
    const authorObj = typeof bundle.author === 'string' ? { name: bundle.author } : bundle.author;
    const authorSlug = slugify(authorObj.slug || authorObj.name || '');
    const match = await findExistingTaxonomyDoc(client, authorType, authorSlug, authorObj.name);
    if (match) {
      resolved.authorRef = normalizePublishedId(match._id);
    } else if (authorSlug) {
      const pubId = `author-${authorSlug}`;
      const doc = {
        _type: authorType,
        name: authorObj.name,
        slug: { _type: 'slug', current: authorSlug },
        ...(authorObj.role ? { role: authorObj.role } : {}),
        ...(authorObj.bio ? { bio: authorObj.bio } : {}),
      };
      if (!dryRun) {
        await client.createDraftDocument({ publishedId: pubId, document: doc, mode, ifExists: 'ignore' });
      }
      resolved.authorRef = toDraftId(pubId);
      resolved.createdTaxonomies.push({ type: authorType, publishedId: pubId, draftId: toDraftId(pubId), dryRun });
    }
  }

  if (resolved.categoryRefs.length === 0 && Array.isArray(bundle.categories) && bundle.categories.length > 0) {
    const catType = profile.categoryType || 'category';
    for (const rawCat of bundle.categories) {
      const catObj = typeof rawCat === 'string' ? { title: rawCat } : rawCat;
      const catSlug = slugify(catObj.slug || catObj.title || '');
      const match = await findExistingTaxonomyDoc(client, catType, catSlug, catObj.title);
      if (match) {
        resolved.categoryRefs.push(normalizePublishedId(match._id));
      } else if (catSlug) {
        const pubId = `category-${catSlug}`;
        const doc = {
          _type: catType,
          title: catObj.title,
          slug: { _type: 'slug', current: catSlug },
          ...(catObj.description ? { description: catObj.description } : {}),
        };
        if (!dryRun) {
          await client.createDraftDocument({ publishedId: pubId, document: doc, mode, ifExists: 'ignore' });
        }
        resolved.categoryRefs.push(toDraftId(pubId));
        resolved.createdTaxonomies.push({ type: catType, publishedId: pubId, draftId: toDraftId(pubId), dryRun });
      }
    }
  }

  const tagField = profile.fieldMap?.tags;
  if (tagField && tagField.itemType !== 'string' && resolved.tagRefs.length === 0 && Array.isArray(bundle.tags)) {
    const tagType = profile.tagType || 'tag';
    for (const rawTag of bundle.tags) {
      const tagObj = typeof rawTag === 'string' ? { title: rawTag } : rawTag;
      const tagSlug = slugify(tagObj.slug || tagObj.title || '');
      const match = await findExistingTaxonomyDoc(client, tagType, tagSlug, tagObj.title);
      if (match) {
        resolved.tagRefs.push(normalizePublishedId(match._id));
      } else if (tagSlug) {
        const pubId = `tag-${tagSlug}`;
        const doc = {
          _type: tagType,
          title: tagObj.title,
          slug: { _type: 'slug', current: tagSlug },
        };
        if (!dryRun) {
          await client.createDraftDocument({ publishedId: pubId, document: doc, mode, ifExists: 'ignore' });
        }
        resolved.tagRefs.push(toDraftId(pubId));
        resolved.createdTaxonomies.push({ type: tagType, publishedId: pubId, draftId: toDraftId(pubId), dryRun });
      }
    }
  }

  return resolved;
}

async function findExistingTaxonomyDoc(client, docType, slug, nameOrTitle) {
  if (!client) return null;
  const res = await client.query(
    `*[_type == $docType && (slug.current == $slug || lower(name) == lower($label) || lower(title) == lower($label))][0]{ _id, name, title, "slug": slug.current }`,
    { docType, slug: slug || '', label: nameOrTitle || '' },
    { perspective: 'raw' }
  );
  return res.result || null;
}

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help', 'stdin', 'use-canonical-schema', 'skip-remote-asset-check', 'dry-run'],
  });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  const dryRun = Boolean(flags['dry-run']);
  const mode = flags.mode || 'auto';
  if (!['auto', 'actions', 'mutate'].includes(mode)) {
    throw new CliUsageError(`Invalid --mode "${mode}". Expected auto, actions, or mutate.`);
  }
  const ifExists = flags['if-exists'] || 'fail';
  if (!['fail', 'update'].includes(ifExists)) {
    throw new CliUsageError(`Invalid --if-exists "${ifExists}". Expected fail or update.`);
  }

  let bundle;
  if (flags.markdown) {
    const mdPath = path.resolve(flags.markdown);
    if (!fs.existsSync(mdPath)) {
      const err = new Error(`Markdown file not found: ${mdPath}`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    bundle = { markdown: fs.readFileSync(mdPath, 'utf8') };
  } else {
    bundle = await readJsonInput(flags.input, Boolean(flags.stdin));
  }

  if (flags.title) bundle.title = flags.title;
  if (flags.slug) bundle.slug = flags.slug;
  if (!bundle.slug && bundle.title) bundle.slug = slugify(bundle.title);

  // Convert markdown -> Portable Text early so TOC and reading time derive accurately
  if (!Array.isArray(bundle.body) && typeof bundle.markdown === 'string') {
    const pt = markdownToPortableText(bundle.markdown, {
      assetMap: bundle.assetMap || {},
      internalRefMap: bundle.internalRefMap || {},
    });
    bundle.body = pt.blocks;
  }

  const { config } = requireValidSanityConfig({
    envFile: flags['env-file'],
    requireToken: !dryRun,
  });
  const client = config.token ? new SanityClient(config) : null;
  const secrets = config.token ? [config.token] : [];

  // Load or inspect schema profile
  let schemaProfile = null;
  if (flags['schema-profile']) {
    const p = path.resolve(flags['schema-profile']);
    if (!fs.existsSync(p)) throw new CliUsageError(`Schema profile file not found: ${p}`);
    schemaProfile = JSON.parse(fs.readFileSync(p, 'utf8'));
  } else if (flags['use-canonical-schema']) {
    schemaProfile = buildCanonicalSchemaProfile();
  } else if (client) {
    const inspected = await runProjectInspection({ envFile: flags['env-file'] });
    schemaProfile = inspected.profile;
  }

  if (!schemaProfile?.schemaPresent) {
    if (flags['use-canonical-schema']) {
      schemaProfile = buildCanonicalSchemaProfile();
    } else {
      const err = new Error(
        'No existing blog schema detected in the target Sanity project. Add schemas/blog-post.ts (and author/category/tag) to Sanity Studio, or pass --use-canonical-schema explicitly.'
      );
      err.exitCode = EXIT_CODES.CONFIG_ERROR;
      err.details = { missingSchemas: schemaProfile?.missingSchemas || ['post', 'author', 'category'] };
      throw err;
    }
  }

  // Resolve deterministic ID & check for duplicates
  const cleanSlug = slugify(bundle.slug || bundle.title || '');
  const publishedId = normalizePublishedId(flags.id || `post-${cleanSlug}`);
  const draftId = toDraftId(publishedId);

  let existingMatches = [];
  if (client) {
    const dupRes = await client.query(
      '*[_type == $postType && (slug.current == $slug || _id == $publishedId || _id == $draftId)]{ _id, _rev, title, "slug": slug.current }',
      { postType: schemaProfile.postType, slug: cleanSlug, publishedId, draftId },
      { perspective: 'raw' }
    );
    existingMatches = dupRes.result || [];

    if (existingMatches.length > 0 && ifExists === 'fail') {
      const err = new Error(
        `Duplicate guard blocked creation: document(s) already exist for slug "${cleanSlug}" or ID "${publishedId}". Use update-post.mjs or --if-exists update.`
      );
      err.exitCode = EXIT_CODES.CONFLICT;
      err.details = { existingMatches };
      throw err;
    }
  }

  // Resolve or create author/categories/tags
  const tax = await resolveOrCreateTaxonomies(client, bundle, schemaProfile, { dryRun, mode });
  if (tax.authorRef) bundle.authorRef = tax.authorRef;
  if (tax.categoryRefs.length > 0) bundle.categoryRefs = tax.categoryRefs;
  if (tax.tagRefs.length > 0) bundle.tagRefs = tax.tagRefs;

  // Compute readingTime and tableOfContents if omitted
  const preCheck = validateBlogContent(bundle, { schemaProfile });
  if (!bundle.readingTime && preCheck.metrics?.readingTimeMinutes) {
    bundle.readingTime = preCheck.metrics.readingTimeMinutes;
  }
  if (!bundle.tableOfContents && Array.isArray(bundle.body)) {
    bundle.tableOfContents = extractTableOfContents(bundle.body);
  }

  // Validate content + referenced asset existence
  const validation = validateBlogContent(bundle, { schemaProfile });
  if (client && !flags['skip-remote-asset-check']) {
    const { assetIds } = extractReferencedIds(bundle);
    if (assetIds.length > 0) {
      const foundAssets = await client.query('*[_id in $ids]._id', { ids: assetIds }, { perspective: 'raw' });
      const foundSet = new Set(foundAssets.result || []);
      for (const aId of assetIds) {
        if (!foundSet.has(aId)) {
          validation.errors.push(`Referenced Sanity image asset "${aId}" not found in dataset "${config.dataset}".`);
        }
      }
      validation.valid = validation.errors.length === 0;
    }
  }

  if (!validation.valid) {
    const err = new Error(`Content validation failed with ${validation.errors.length} error(s).`);
    err.exitCode = EXIT_CODES.INVALID_INPUT;
    err.details = validation;
    throw err;
  }

  const mapped = mapCanonicalPostToSchema(bundle, schemaProfile, {
    defaultPublishedAt: bundle.publishedAt || null,
  });

  if (dryRun) {
    emitJson({
      ok: true,
      dryRun: true,
      action: existingMatches.length > 0 ? 'update-draft' : 'create-draft',
      publishedId,
      draftId,
      schemaSource: schemaProfile.detectedSource,
      adaptations: mapped.adaptations,
      createdTaxonomies: tax.createdTaxonomies,
      validation,
      documentPreview: { _id: draftId, ...mapped.document },
    });
    return;
  }

  let writeRes;
  let actionPerformed;
  if (existingMatches.length > 0 && ifExists === 'update') {
    const existingTarget = existingMatches.find((m) => m._id === draftId) || existingMatches[0];
    const targetPubId = normalizePublishedId(existingTarget._id);
    const targetDraftId = toDraftId(targetPubId);
    logDiagnostic('INFO', `Updating existing draft ${targetDraftId}...`, secrets);
    writeRes = await client.editDraftDocument({
      publishedId: targetPubId,
      versionId: targetDraftId,
      patch: { set: mapped.document },
      mode,
    });
    actionPerformed = 'updated-existing-draft';
  } else {
    logDiagnostic('INFO', `Creating draft ${draftId} in dataset "${config.dataset}"...`, secrets);
    writeRes = await client.createDraftDocument({
      publishedId,
      document: mapped.document,
      mode,
      ifExists: 'fail',
    });
    actionPerformed = 'created-draft';
  }

  // Phase 12: Mandatory read-back verification from Sanity Content Lake
  const verifyRes = await client.getDocumentVersionsById(publishedId);
  const savedDraft = verifyRes.draft;
  if (!savedDraft) {
    const err = new Error(`Write succeeded (${writeRes?.transactionId || 'no txId'}) but read-back verification did not find "${draftId}".`);
    err.exitCode = EXIT_CODES.API_ERROR;
    throw err;
  }

  const bodyFieldName = schemaProfile.fieldMap.body?.name || 'body';
  const titleFieldName = schemaProfile.fieldMap.title?.name || 'title';
  const slugFieldName = schemaProfile.fieldMap.slug?.name || 'slug';

  const verification = {
    verified: savedDraft[titleFieldName] === mapped.document[titleFieldName] &&
      savedDraft[slugFieldName]?.current === mapped.slug,
    _id: savedDraft._id,
    _rev: savedDraft._rev,
    _type: savedDraft._type,
    title: savedDraft[titleFieldName],
    slug: savedDraft[slugFieldName]?.current,
    bodyBlockCount: Array.isArray(savedDraft[bodyFieldName]) ? savedDraft[bodyFieldName].length : 0,
  };

  if (!verification.verified) {
    const err = new Error('Post-save verification mismatch between submitted fields and Sanity stored document.');
    err.exitCode = EXIT_CODES.API_ERROR;
    err.details = { verification };
    throw err;
  }

  emitJson({
    ok: true,
    status: 'draft',
    actionPerformed,
    publishedId,
    draftId: savedDraft._id,
    transactionId: writeRes?.transactionId ?? null,
    schemaSource: schemaProfile.detectedSource,
    adaptations: mapped.adaptations,
    createdTaxonomies: tax.createdTaxonomies,
    verification,
    warnings: [...validation.warnings, ...(writeRes?.warnings || [])],
  });
}

main().catch((err) => {
  process.exitCode = handleCliError(err);
});
