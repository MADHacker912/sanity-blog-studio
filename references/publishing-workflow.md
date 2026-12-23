# 14-Phase Autonomous Publishing Workflow & Safety Rules

Follow all 14 phases in sequence while maintaining recoverable checkpoints and strict user-control boundaries.

## 1. Action Boundaries & Safety Defaults

| Action | Default Policy | Guardrail |
| --- | --- | --- |
| Read queries, schema inspection, slug checks | **Automatic** | Read-only GROQ against dataset |
| Creating new blog drafts (`drafts.<id>`) | **Allowed when requested** | Duplicate slug/ID check + read-back verification |
| Updating an existing post | **Requires exact target ID/slug** | Ambiguous targets fail; optimistic revision check + preserves unrelated fields |
| Publishing (`sanity.action.document.publish`) | **Requires explicit user authorization** | `scripts/publish-post.mjs` refuses to run without `--confirm` |
| Scheduling via Content Releases | **Requires explicit user authorization** | Requires `--schedule <ISO8601> --confirm` + plan support |
| Deleting / unpublishing | **Requires explicit confirmation** | Never run unrequested deletes |
| Production schema modification | **Forbidden automatically** | Explain missing schema and reference `schemas/*.ts` |

**Default mode is always `draft`.** Never publish a newly created blog post unless the user explicitly asks to publish it (e.g., *"and publish it to my Sanity CMS"*).

## 2. Step-by-Step Phase Mapping

1. **PHASE 1 — Understand Request**: Classify intent (`create`, `update`, `add-visuals`, `series`, `publish`, `inspect`), topic, audience, format (`technical`, `tutorial`, `editorial`, `news`), length, visual needs, SEO goals, and publish authorization.
2. **PHASE 2 — Research Topic & Inspect Sanity**:
   - Validate config: `node scripts/validate-config.mjs --verify-remote`
   - Inspect target schema & existing taxonomies: `node scripts/inspect-project.mjs`
   - Query existing posts for internal links and slug uniqueness: `node scripts/query-content.mjs --limit 25`
   - Research factual details if tools permit; never fabricate unverified statistics, benchmarks, or citations.
3. **PHASE 3 — Plan Blog Structure**: Select blueprint from `templates/` (`technical-blog.json`, `tutorial-blog.json`, `editorial-blog.json`, `news-blog.json`), outline H2/H3 hierarchy, internal links, and FAQs.
4. **PHASE 4 — Generate Content**: Write comprehensive, original long-form sections (intro, TOC, H2/H3 sections, lists, callouts, code blocks, FAQs, conclusion, references).
5. **PHASE 5 — Plan Visuals**: Build the Visual Asset Plan (`mainImage`, section illustrations/diagrams, optional `imageGallery`, `ogImage`) with purpose, placement, concept, aspect ratio, alt text, and caption.
6. **PHASE 6 — Generate or Source Visuals**: Generate images via available tools (or build clean SVG diagrams), or cleanly record missing-capability limitations without fabricating URLs.
7. **PHASE 7 — Upload Assets**: Upload verified images via `node scripts/upload-image.mjs --file ...` (with SHA-1 deduplication). Capture returned `sanity.imageAsset` `_id`s and CDN URLs. Save the draft JSON locally first so no generated copy is lost if an upload fails!
8. **PHASE 8 — Build Portable Text**: Convert structured sections/Markdown + uploaded image refs + verified internal refs into Sanity Portable Text JSON (`scripts/lib/portable-text.mjs`), respecting target schema block types.
9. **PHASE 9 — Generate SEO Metadata**: Populate natural `metaTitle`, `metaDescription`, `slug`, `primaryKeyword`, `secondaryKeywords`, `ogTitle`, `ogDescription`, `ogImage`, and verified `canonicalUrl`.
10. **PHASE 10 — Validate Document**: Run `node scripts/validate-content.mjs --input <bundle.json> --schema-profile <profile.json>` (and check slug uniqueness). Fix all validation errors before touching Sanity.
11. **PHASE 11 — Create or Update Sanity Document**:
    - Create draft: `node scripts/create-post.mjs --input <bundle.json> --schema-profile <profile.json>`
    - Or update existing: `node scripts/update-post.mjs --id <id> --input <patch.json>`
    - Ensure missing taxonomy docs (`author`, `category`, `tag`) are resolved or created idempotently first (and published if strong references are required for publishing).
12. **PHASE 12 — Verify Saved Content**: `create-post.mjs` / `update-post.mjs` automatically re-query the saved document from Sanity (`perspective=raw`) and assert title, slug, body block count, asset refs, and SEO fields match what was written.
13. **PHASE 13 — Publish (Only If Authorized)**:
    - Run `node scripts/publish-post.mjs --id <publishedId> --confirm` (or `--schedule <ISO8601> --confirm`).
    - Verify `published` perspective returns the live document (`perspective=published`). If publishing fails, the `drafts.<publishedId>` document stays safely intact.
14. **PHASE 14 — Return Final Report**: Report document ID (`publishedId` & `draftId`), publication state, schema adaptations, uploaded asset IDs/URLs, SEO summary, verification evidence, and any warnings/limitations.

## 3. Recovery & Idempotency Guarantees

- Always keep a local working JSON bundle (in a gitignored `tmp/` directory or memory) before running network mutations so image upload or API failures never lose the authored post.
- Deterministic `publishedId` derivation (`post-<slug>`) plus pre-flight GROQ slug/ID conflict checks prevent accidental duplicate posts when retrying a failed run.
- Use `--dry-run` on `create-post.mjs`, `update-post.mjs`, and `publish-post.mjs` whenever testing payload mapping before mutating live data.
