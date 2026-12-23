#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CliUsageError, EXIT_CODES, emitJson, handleCliError, parseCliArgs, readJsonInput } from './lib/cli-utils.mjs';
import { loadSanityConfig, requireValidSanityConfig } from './lib/config.mjs';
import { extractReferencedIds, validateBlogContent } from './lib/content-validator.mjs';
import { SanityClient, normalizePublishedId } from './lib/sanity-client.mjs';
import { buildCanonicalSchemaProfile } from './lib/schema-mapper.mjs';

const HELP = `Usage: node scripts/validate-content.mjs [OPTIONS]

Validates a blog post bundle (title, slug, Portable Text, image assets, SEO, references, schema compatibility).

Options:
  --input PATH            Path to post bundle JSON (or "-" / --stdin)
  --markdown PATH         Path to Markdown body file (combined with metadata flags)
  --title TEXT            Post title (with --markdown)
  --slug SLUG             Post slug (with --markdown)
  --excerpt TEXT          Post excerpt (with --markdown)
  --schema-profile PATH   Path to SchemaProfile JSON produced by inspect-project.mjs
  --use-canonical-schema  Validate against bundled canonical blog schema
  --check-remote          Query Sanity to check slug uniqueness and verify asset/reference IDs exist
  --require-main-image    Fail if mainImage is missing
  --min-words N           Minimum body word count warning threshold (default: 150)
  --ignore-id ID          Ignore this publishedId during duplicate slug checks (useful for updates)
  --env-file PATH         Optional .env path
  -h, --help              Show this help message
`;

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help', 'stdin', 'check-remote', 'require-main-image', 'use-canonical-schema'],
  });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  let rawBundle;
  if (flags.markdown) {
    const mdPath = path.resolve(flags.markdown);
    if (!fs.existsSync(mdPath)) {
      const err = new Error(`Markdown file not found: ${mdPath}`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    rawBundle = {
      title: flags.title || '',
      slug: flags.slug || '',
      excerpt: flags.excerpt || '',
      markdown: fs.readFileSync(mdPath, 'utf8'),
    };
  } else {
    rawBundle = await readJsonInput(flags.input, Boolean(flags.stdin));
  }

  let schemaProfile = null;
  if (flags['schema-profile']) {
    const p = path.resolve(flags['schema-profile']);
    if (!fs.existsSync(p)) throw new CliUsageError(`Schema profile not found: ${p}`);
    schemaProfile = JSON.parse(fs.readFileSync(p, 'utf8'));
  } else if (flags['use-canonical-schema']) {
    schemaProfile = buildCanonicalSchemaProfile();
  }

  let existingSlugs = [];
  const remoteChecks = { checked: false, missingAssets: [], missingReferences: [], duplicateMatches: [] };

  if (flags['check-remote']) {
    const { config } = requireValidSanityConfig({ envFile: flags['env-file'], requireToken: false });
    const client = new SanityClient(config);
    const postType = schemaProfile?.postType || 'post';
    const checkSlug = rawBundle.slug || '';
    const ignoreId = flags['ignore-id'] ? normalizePublishedId(flags['ignore-id']) : null;

    if (checkSlug) {
      const dupRes = await client.query(
        '*[_type == $postType && slug.current == $slug]{ _id, title, "slug": slug.current }',
        { postType, slug: checkSlug },
        { perspective: 'raw' }
      );
      const matches = (dupRes.result || []).filter(
        (d) => !ignoreId || normalizePublishedId(d._id) !== ignoreId
      );
      remoteChecks.duplicateMatches = matches;
      if (matches.length > 0) existingSlugs = [checkSlug];
    }

    const { assetIds, docRefIds } = extractReferencedIds(rawBundle);
    const allIds = [...assetIds, ...docRefIds];
    if (allIds.length > 0) {
      const foundRes = await client.query(
        '*[_id in $ids]._id',
        { ids: allIds },
        { perspective: 'raw' }
      );
      const foundSet = new Set(foundRes.result || []);
      remoteChecks.missingAssets = assetIds.filter((id) => !foundSet.has(id));
      remoteChecks.missingReferences = docRefIds.filter((id) => !foundSet.has(id));
    }
    remoteChecks.checked = true;
  } else {
    loadSanityConfig({ envFile: flags['env-file'], requireToken: false });
  }

  const validation = validateBlogContent(rawBundle, {
    schemaProfile,
    existingSlugs,
    minWords: flags['min-words'] ? Number(flags['min-words']) : 150,
    requireMainImage: Boolean(flags['require-main-image']),
  });

  for (const assetId of remoteChecks.missingAssets) {
    validation.errors.push(`Referenced Sanity image asset "${assetId}" does not exist in dataset.`);
  }
  for (const refId of remoteChecks.missingReferences) {
    validation.errors.push(`Referenced Sanity document "${refId}" does not exist in dataset.`);
  }
  validation.valid = validation.errors.length === 0;

  emitJson({
    ok: validation.valid,
    ...validation,
    ...(remoteChecks.checked ? { remoteChecks } : {}),
  });

  if (!validation.valid) {
    process.exitCode = remoteChecks.duplicateMatches.length > 0
      ? EXIT_CODES.CONFLICT
      : EXIT_CODES.INVALID_INPUT;
  }
}

const isEntry = process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isEntry) {
  main().catch((err) => {
    process.exitCode = handleCliError(err);
  });
}
