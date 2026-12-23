#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { runProjectInspection } from './inspect-project.mjs';
import { CliUsageError, EXIT_CODES, emitJson, handleCliError, logDiagnostic, parseCliArgs, readJsonInput } from './lib/cli-utils.mjs';
import { requireValidSanityConfig } from './lib/config.mjs';
import { generateKey, markdownToPortableText, normalizeAndAdaptPortableText } from './lib/portable-text.mjs';
import { SanityClient, normalizePublishedId, toDraftId } from './lib/sanity-client.mjs';
import { buildCanonicalSchemaProfile, mapCanonicalPostToSchema } from './lib/schema-mapper.mjs';

const HELP = `Usage: node scripts/update-post.mjs [OPTIONS]

Safely updates an existing blog post draft without overwriting unrelated fields.
If only a published document exists, Sanity Actions API automatically initializes the draft before patching.

Target options (choose one):
  --id ID                 Document _id (published or drafts.<id>)
  --slug SLUG             Find unique document by slug.current

Update payload options:
  --input PATH            JSON bundle of partial fields to update (or "-" / --stdin)
  --append-markdown PATH  Append Markdown sections/blocks to existing Portable Text body
  --insert-images PATH    JSON array of { image, afterHeading?, index? } to insert into body
  --unset FIELDS          Comma-separated field names to unset
  --schema-profile PATH   Optional SchemaProfile JSON
  --use-canonical-schema  Use canonical schema profile if needed
  --mode MODE             auto | actions | mutate (default: auto)
  --dry-run               Preview patch payload without mutating Sanity
  --env-file PATH         Optional .env path
  -h, --help              Show this help message
`;

/**
 * Inserts image blocks into a Portable Text array either after a matching heading text or at an index.
 */
export function insertImagesIntoBody(existingBody, insertions) {
  const blocks = Array.isArray(existingBody) ? [...existingBody] : [];
  for (let idx = 0; idx < insertions.length; idx += 1) {
    const item = insertions[idx];
    const imgBlock = {
      _type: 'image',
      _key: item.image?._key || generateKey('img', `ins:${idx}:${item.image?.asset?._ref || idx}`),
      ...item.image,
    };

    let insertAt = blocks.length;
    if (typeof item.index === 'number' && item.index >= 0 && item.index <= blocks.length) {
      insertAt = item.index;
    } else if (item.afterHeading) {
      const needle = item.afterHeading.toLowerCase().trim();
      const foundIdx = blocks.findIndex((b) => {
        if (b?._type !== 'block' || !/^h[2-4]$/.test(b.style || '')) return false;
        const txt = (b.children || []).map((c) => c?.text || '').join('').toLowerCase();
        return txt.includes(needle);
      });
      if (foundIdx !== -1) insertAt = foundIdx + 1;
    }
    blocks.splice(insertAt, 0, imgBlock);
  }
  return blocks;
}

async function resolveTargetDocument(client, { id, slug, postType }) {
  if (id) {
    const versions = await client.getDocumentVersionsById(id);
    if (!versions.draft && !versions.published) {
      const err = new Error(`Document "${normalizePublishedId(id)}" was not found.`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    return {
      publishedId: versions.publishedId,
      draftId: versions.draftId,
      currentDoc: versions.draft || versions.published,
      hadDraft: Boolean(versions.draft),
      hadPublished: Boolean(versions.published),
    };
  }

  const res = await client.query(
    '*[_type == $postType && slug.current == $slug]{ _id, _rev, title, "slug": slug.current }',
    { postType, slug },
    { perspective: 'raw' }
  );
  const matches = res.result || [];
  const baseIds = [...new Set(matches.map((m) => normalizePublishedId(m._id)))];
  if (baseIds.length === 0) {
    const err = new Error(`No "${postType}" document found matching slug "${slug}".`);
    err.exitCode = EXIT_CODES.NOT_FOUND;
    throw err;
  }
  if (baseIds.length > 1) {
    const err = new Error(`Ambiguous slug "${slug}" matches multiple documents (${baseIds.join(', ')}). Specify --id explicitly.`);
    err.exitCode = EXIT_CODES.CONFLICT;
    err.details = { matches };
    throw err;
  }

  const versions = await client.getDocumentVersionsById(baseIds[0]);
  return {
    publishedId: versions.publishedId,
    draftId: versions.draftId,
    currentDoc: versions.draft || versions.published,
    hadDraft: Boolean(versions.draft),
    hadPublished: Boolean(versions.published),
  };
}

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help', 'stdin', 'use-canonical-schema', 'dry-run'],
  });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!flags.id && !flags.slug) {
    throw new CliUsageError('Specify either --id ID or --slug SLUG to identify the target post.');
  }

  const dryRun = Boolean(flags['dry-run']);
  const mode = flags.mode || 'auto';
  const { config } = requireValidSanityConfig({ envFile: flags['env-file'] });
  const client = new SanityClient(config);
  const secrets = [config.token];

  let schemaProfile = null;
  if (flags['schema-profile']) {
    schemaProfile = JSON.parse(fs.readFileSync(path.resolve(flags['schema-profile']), 'utf8'));
  } else if (flags['use-canonical-schema']) {
    schemaProfile = buildCanonicalSchemaProfile();
  } else {
    const inspected = await runProjectInspection({ envFile: flags['env-file'] });
    schemaProfile = inspected.profile?.schemaPresent ? inspected.profile : buildCanonicalSchemaProfile();
  }

  const target = await resolveTargetDocument(client, {
    id: flags.id,
    slug: flags.slug,
    postType: schemaProfile.postType || 'post',
  });

  const bodyField = schemaProfile.fieldMap?.body?.name || 'body';
  let setFields = {};
  const adaptations = [];

  if (flags.input || flags.stdin) {
    const partialBundle = await readJsonInput(flags.input, Boolean(flags.stdin));
    if (typeof partialBundle.markdown === 'string' && !Array.isArray(partialBundle.body)) {
      const pt = markdownToPortableText(partialBundle.markdown, {
        assetMap: partialBundle.assetMap || {},
        internalRefMap: partialBundle.internalRefMap || {},
      });
      partialBundle.body = pt.blocks;
    }
    const mapped = mapCanonicalPostToSchema(partialBundle, schemaProfile);
    const { _type, ...fieldsWithoutType } = mapped.document;
    setFields = fieldsWithoutType;
    adaptations.push(...mapped.adaptations);
  }

  if (flags['append-markdown']) {
    const mdPath = path.resolve(flags['append-markdown']);
    if (!fs.existsSync(mdPath)) {
      const err = new Error(`Markdown file not found: ${mdPath}`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    const pt = markdownToPortableText(fs.readFileSync(mdPath, 'utf8'));
    const adapted = normalizeAndAdaptPortableText(pt.blocks, schemaProfile.portableTextCapabilities);
    const baseBody = Array.isArray(setFields[bodyField])
      ? setFields[bodyField]
      : Array.isArray(target.currentDoc?.[bodyField])
        ? target.currentDoc[bodyField]
        : [];
    setFields[bodyField] = [...baseBody, ...adapted.blocks];
    adaptations.push(...adapted.adaptations);
  }

  if (flags['insert-images']) {
    const imgPath = path.resolve(flags['insert-images']);
    if (!fs.existsSync(imgPath)) {
      const err = new Error(`Insert images file not found: ${imgPath}`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    const insertions = JSON.parse(fs.readFileSync(imgPath, 'utf8'));
    if (!Array.isArray(insertions) || insertions.length === 0) {
      throw new CliUsageError('--insert-images file must contain a non-empty JSON array.');
    }
    const baseBody = Array.isArray(setFields[bodyField])
      ? setFields[bodyField]
      : Array.isArray(target.currentDoc?.[bodyField])
        ? target.currentDoc[bodyField]
        : [];
    setFields[bodyField] = insertImagesIntoBody(baseBody, insertions);
  }

  const unsetFields = flags.unset
    ? flags.unset.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  if (Object.keys(setFields).length === 0 && unsetFields.length === 0) {
    throw new CliUsageError('Nothing to update: supply --input, --append-markdown, --insert-images, or --unset.');
  }

  const patch = {
    ...(Object.keys(setFields).length > 0 ? { set: setFields } : {}),
    ...(unsetFields.length > 0 ? { unset: unsetFields } : {}),
  };

  if (dryRun) {
    emitJson({
      ok: true,
      dryRun: true,
      publishedId: target.publishedId,
      draftId: target.draftId,
      hadDraft: target.hadDraft,
      hadPublished: target.hadPublished,
      adaptations,
      patch,
    });
    return;
  }

  logDiagnostic('INFO', `Patching draft ${target.draftId} in dataset "${config.dataset}"...`, secrets);
  const effectiveMode = mode === 'auto' && !target.hadDraft && config.supportsActions
    ? 'actions'
    : mode;

  if (effectiveMode === 'mutate' && !target.hadDraft && target.hadPublished) {
    // Ensure draft exists before mutating when Actions API is disabled
    const clone = { ...target.currentDoc, _id: target.draftId };
    delete clone._rev;
    delete clone._createdAt;
    delete clone._updatedAt;
    await client.mutate([{ createIfNotExists: clone }], { visibility: 'sync' });
  }

  const editRes = await client.editDraftDocument({
    publishedId: target.publishedId,
    versionId: target.draftId,
    patch,
    mode: effectiveMode,
    ifRevisionID: target.hadDraft ? target.currentDoc._rev : undefined,
  });

  // Read back updated draft for verification
  const after = await client.getDocumentVersionsById(target.publishedId);
  if (!after.draft) {
    const err = new Error(`Update completed (${editRes?.transactionId || 'no txId'}) but updated draft "${target.draftId}" could not be read back.`);
    err.exitCode = EXIT_CODES.API_ERROR;
    throw err;
  }

  emitJson({
    ok: true,
    status: 'draft',
    publishedId: target.publishedId,
    draftId: after.draft._id,
    transactionId: editRes?.transactionId ?? null,
    updatedFields: Object.keys(setFields),
    unsetFields,
    adaptations,
    verification: {
      verified: true,
      _id: after.draft._id,
      _rev: after.draft._rev,
      previousRev: target.currentDoc?._rev || null,
      bodyBlockCount: Array.isArray(after.draft[bodyField]) ? after.draft[bodyField].length : 0,
    },
    warnings: editRes?.warnings ?? [],
  });
}

const isEntry = process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isEntry) {
  main().catch((err) => {
    process.exitCode = handleCliError(err);
  });
}
