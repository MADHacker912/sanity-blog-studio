#!/usr/bin/env node
import { CliUsageError, EXIT_CODES, emitJson, handleCliError, parseCliArgs } from './lib/cli-utils.mjs';
import { requireValidSanityConfig } from './lib/config.mjs';
import { SanityClient, normalizePublishedId, toDraftId } from './lib/sanity-client.mjs';

const HELP = `Usage: node scripts/query-content.mjs [OPTIONS]

Queries Sanity Content Lake documents via GROQ for research, internal linking, and duplicate checks.

Options:
  --type TYPE           Document _type to query (default: post)
  --id ID               Fetch published and draft versions of a specific document ID
  --slug SLUG           Fetch document(s) matching slug.current
  --search TEXT         Case-insensitive title/excerpt search filter
  --perspective MODE    published | drafts | raw (default: raw)
  --limit N             Maximum results (1-100, default: 20)
  --groq QUERY          Execute a custom read-only GROQ query
  --params JSON         JSON object of GROQ parameters (without $ prefix)
  --env-file PATH       Optional .env path
  -h, --help            Show this help message
`;

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help'],
  });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  const { config } = requireValidSanityConfig({ envFile: flags['env-file'], requireToken: false });
  const client = new SanityClient(config);

  const perspective = flags.perspective || 'raw';
  if (!['published', 'drafts', 'raw'].includes(perspective)) {
    throw new CliUsageError(`Invalid --perspective "${perspective}". Expected published, drafts, or raw.`);
  }

  if (flags.groq) {
    let params = {};
    if (flags.params) {
      try {
        params = JSON.parse(flags.params);
      } catch (err) {
        throw new CliUsageError(`Invalid --params JSON: ${err.message}`);
      }
    }
    const res = await client.query(flags.groq, params, { perspective });
    emitJson({
      ok: true,
      mode: 'custom-groq',
      perspective,
      ms: res.ms,
      result: res.result,
    });
    return;
  }

  if (flags.id) {
    const publishedId = normalizePublishedId(flags.id);
    const draftId = toDraftId(publishedId);
    const res = await client.query(
      `{
        "published": *[_id == $publishedId][0],
        "draft": *[_id == $draftId][0]
      }`,
      { publishedId, draftId },
      { perspective: 'raw' }
    );
    const found = Boolean(res.result?.published || res.result?.draft);
    if (!found) {
      const err = new Error(`Document "${publishedId}" was not found (checked published and draft).`);
      err.exitCode = EXIT_CODES.NOT_FOUND;
      throw err;
    }
    emitJson({
      ok: true,
      mode: 'by-id',
      publishedId,
      draftId,
      hasPublished: Boolean(res.result.published),
      hasDraft: Boolean(res.result.draft),
      documents: res.result,
    });
    return;
  }

  const docType = flags.type || 'post';
  const limit = Math.min(100, Math.max(1, Number(flags.limit || 20)));

  if (flags.slug) {
    const res = await client.query(
      `*[_type == $docType && slug.current == $slug][0...$limit]{
        _id, _type, _rev, _createdAt, _updatedAt, title, name,
        "slug": slug.current,
        excerpt, summary, publishedAt,
        "hasBody": defined(body) || defined(content),
        "seo": seo
      }`,
      { docType, slug: flags.slug, limit },
      { perspective }
    );
    emitJson({
      ok: true,
      mode: 'by-slug',
      type: docType,
      slug: flags.slug,
      perspective,
      count: Array.isArray(res.result) ? res.result.length : 0,
      documents: res.result || [],
    });
    return;
  }

  const search = flags.search ? `*${flags.search}*` : null;
  const groq = search
    ? `*[_type == $docType && (title match $search || name match $search || excerpt match $search)] | order(_updatedAt desc)[0...$limit]{
        _id, _type, _rev, _updatedAt, title, name,
        "slug": slug.current,
        excerpt, summary, publishedAt
      }`
    : `*[_type == $docType] | order(_updatedAt desc)[0...$limit]{
        _id, _type, _rev, _updatedAt, title, name,
        "slug": slug.current,
        excerpt, summary, publishedAt
      }`;

  const res = await client.query(
    groq,
    search ? { docType, search, limit } : { docType, limit },
    { perspective }
  );

  emitJson({
    ok: true,
    mode: 'list',
    type: docType,
    perspective,
    count: Array.isArray(res.result) ? res.result.length : 0,
    documents: res.result || [],
  });
}

main().catch((err) => {
  process.exitCode = handleCliError(err);
});
