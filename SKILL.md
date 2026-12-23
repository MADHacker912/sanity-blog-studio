---
name: sanity-blog-studio
description: Autonomous Sanity CMS blog studio for researching, planning, authoring, illustrating, SEO-optimizing, validating, updating, and publishing structured Portable Text blog posts directly to Sanity Content Lake. Use when creating, updating, illustrating, inspecting, or publishing blog posts, tutorials, articles, series, authors, categories, tags, or SEO metadata in Sanity CMS.
license: MIT
compatibility: Requires Node.js 20+ and outbound HTTPS access to Sanity Content Lake (*.api.sanity.io). Requires SANITY_PROJECT_ID, SANITY_DATASET, and SANITY_TOKEN environment variables for live CMS operations.
metadata:
  author: Saksham Gupta
  version: "1.0.0"
---

# Sanity Autonomous Blog Studio

End-to-end autonomous skill for producing publication-grade, visually illustrated, SEO-optimized Sanity CMS blog posts with schema introspection, valid Portable Text, asset uploads, read-back verification, and draft-first safety.

## Core Rules & Safety Boundaries

1. **Draft-first by default.** Create or update `drafts.<id>` documents unless the user **explicitly authorizes** publishing or scheduling (`--confirm` required on [publish-post.mjs](scripts/publish-post.mjs)).
2. **Never fabricate facts, citations, internal links, or image URLs.** If web research or image generation is unavailable in your agent environment, state the limitation explicitly rather than inventing statistics or placeholder URLs.
3. **Never touch production schemas silently.** Inspect the target project first with [inspect-project.mjs](scripts/inspect-project.mjs). Map content to the real schema. If required blog schemas are missing, explain the gap and share the compatible Studio definitions in [schemas/](schemas/index.ts).
4. **Never expose secrets.** Read `SANITY_PROJECT_ID`, `SANITY_DATASET`, `SANITY_API_VERSION`, and `SANITY_TOKEN` from environment variables or a gitignored `.env`. Never print tokens in logs or commit `.env`.
5. **Never trust HTTP 200 alone.** Always validate before writing ([validate-content.mjs](scripts/validate-content.mjs)) and verify saved documents by querying Sanity back (`perspective=raw` / `published`).
6. **Prevent duplicates & preserve content.** Check existing slugs/IDs first, use deterministic IDs on retries, keep draft artifacts recoverable if an asset upload or publish step fails, and never overwrite unrelated document fields during updates.

## Available Scripts

All scripts are zero-dependency Node.js ESM CLIs (`Node >= 20`), support `--help`, accept flags/JSON files/stdin without interactive TTY prompts, emit structured JSON to `stdout`, and write diagnostics to `stderr`.

- `scripts/validate-config.mjs` — Validate env vars (`SANITY_PROJECT_ID`, `SANITY_DATASET`, `SANITY_API_VERSION`, `SANITY_TOKEN`) and optionally verify remote dataset reachability (`--verify-remote`).
- `scripts/inspect-project.mjs` — Inspect Sanity schemas (`schema.json`, local Studio files, deployed `_.schemas.*`, and live GROQ sampling), list existing authors/categories/tags, and emit a `SchemaProfile` JSON.
- `scripts/query-content.mjs` — Query existing posts, authors, categories, tags, or custom read-only GROQ queries for research, deduplication, and verified internal linking.
- `scripts/upload-image.mjs` — Validate and upload local image files or HTTPS image URLs to Sanity Assets (`sanity.imageAsset`) with SHA-1 deduplication (plus optional `--generate` via configured `OPENAI_API_KEY` or `GEMINI_API_KEY` if the host agent lacks native image generation).
- `scripts/validate-content.mjs` — Run quality control checks: title, slug format/uniqueness, heading hierarchy, Portable Text structure, markDefs integrity, image asset references, alt text, SEO bounds, and schema compatibility.
- `scripts/create-post.mjs` — Map a blog bundle to the inspected Sanity schema, resolve/create missing taxonomy references, create `drafts.<id>` via Sanity Actions API (or `--dry-run`), and read back from Sanity to verify.
- `scripts/update-post.mjs` — Safely patch an existing post by `--id` or `--slug` (supports field updates, adding Portable Text blocks/illustrations, and optimistic `_rev` checks) with read-back verification.
- `scripts/publish-post.mjs` — Explicitly publish (`--confirm`), unpublish (`--unpublish --confirm`), or schedule via Content Releases (`--schedule <ISO8601> --confirm`) with read-back verification.

## Reference Guides (Load On Demand)

- Sanity HTTP endpoints, Actions vs. Mutations, perspectives, errors: [references/sanity-api.md](references/sanity-api.md)
- Schema inspection, field mapping, missing-schema handling: [references/schema-guide.md](references/schema-guide.md)
- Portable Text JSON anatomy, spans, annotations, custom blocks: [references/portable-text.md](references/portable-text.md)
- Visual asset planning, generation fallback, Sanity uploads: [references/image-management.md](references/image-management.md)
- Natural SEO, Open Graph, internal links, JSON-LD guidance: [references/seo-guide.md](references/seo-guide.md)
- 14-phase workflow, recovery, idempotency, safety gates: [references/publishing-workflow.md](references/publishing-workflow.md)

## Execution Workflow (14 Phases)

### Phase 1: Understand Request
Identify intent (`create`, `update`, `add-visuals`, `series`, `publish`, `inspect`), topic, target audience, content type (`technical`, `tutorial`, `editorial`, `news`), tone, visual scope, SEO requirements, and whether publishing was explicitly authorized. If critical details (e.g., target post for an ambiguous update) are missing, ask one concise clarifying question; otherwise apply sensible defaults (`draft` mode, `technical` or `editorial` blueprint).

### Phase 2: Research Topic & Inspect Sanity
1. Validate Sanity configuration:
   ```bash
   node scripts/validate-config.mjs --verify-remote
   ```
2. Inspect the project's schema and existing taxonomies (`--studio-dir` if local Sanity Studio exists):
   ```bash
   node scripts/inspect-project.mjs --out tmp/schema-profile.json
   ```
   If no blog schema exists yet, inspect [schemas/blog-post.ts](schemas/blog-post.ts), explain the missing schema to the user, and only proceed with canonical mapping if explicitly creating into a compatible or sandbox dataset (`--use-canonical-schema`).
3. Query recent posts/authors/categories/tags for internal link candidates and slug conflict checks:
   ```bash
   node scripts/query-content.mjs --type post --limit 25
   ```
4. Perform factual research using available web/search/codebase tools when supported; cite only verified sources.

### Phase 3: Plan Blog Structure
Load the closest blueprint from `templates/` (`technical-blog.json`, `tutorial-blog.json`, `editorial-blog.json`, `news-blog.json`) and plan: title, URL slug, excerpt, table of contents, H2/H3 outline, code blocks/callouts, verified internal links, FAQs, conclusion, and references.

### Phase 4: Generate Content
Draft rich, original, audience-appropriate content. Author body content in structured Markdown or structured Portable Text blocks with concrete examples, ordered/unordered lists, blockquotes, fenced code blocks, callouts, and FAQs.

### Phase 5: Plan Visuals
Create a Visual Asset Plan (see [references/image-management.md](references/image-management.md)) specifying purpose, placement (`mainImage`, section index/heading, `imageGallery`, `seo.ogImage`), visual concept, aspect ratio, `alt` text, `caption`, and source strategy (`generate` / `diagram` / `source`).

### Phase 6: Generate or Source Visuals
- If your agent environment has an image generation tool, generate bespoke high-craft editorial images (16:9 hero, 4:3/3:2 section visuals) and save them locally under `tmp/`.
- For clean architecture/workflow diagrams, generate clean SVG diagrams or raster visuals.
- If no image generation tool or configured image API key is available, **do not insert fake URLs**. Record the limitation and supply the Visual Asset Plan prompts in the final report.

### Phase 7: Upload Assets
Upload every local or verified HTTPS visual into Sanity Content Lake:
```bash
node scripts/upload-image.mjs --file tmp/hero.png --filename hero.png --title "Hero" --alt "..." --caption "..."
```
Record the returned `sanity.imageAsset` `_id` (`_ref`) and `url`.

### Phase 8–9: Build Portable Text & SEO Metadata
Assemble a blog bundle JSON (or Markdown + metadata JSON) containing:
- `title`, `slug`, `excerpt`, `publishedAt`, `author`, `categories`, `tags`, `mainImage`
- Structured `body` (converted to Portable Text via `scripts/lib/portable-text.mjs` if Markdown/sections are supplied)
- Natural `seo` fields (`metaTitle`, `metaDescription`, `primaryKeyword`, `secondaryKeywords`, `ogTitle`, `ogDescription`, `ogImage`, optional `canonicalUrl` only when `BLOG_BASE_URL` is configured)
- `faqs` and `references` (mapped to top-level schema fields if present, or cleanly embedded as structured Portable Text sections if not)

### Phase 10: Validate Document
Run strict pre-flight validation against the inspected `SchemaProfile`:
```bash
node scripts/validate-content.mjs --input tmp/post-bundle.json --schema-profile tmp/schema-profile.json --check-remote
```
Resolve every validation error (missing alt text, invalid `_ref`, skipped headings, duplicate slug, out-of-bounds SEO metadata) before writing to Sanity.

### Phase 11–12: Create or Update Sanity Document & Verify
- **New post (draft):**
  ```bash
  node scripts/create-post.mjs --input tmp/post-bundle.json --schema-profile tmp/schema-profile.json
  ```
- **Existing post update (e.g., adding sections or 3 illustrations):**
  ```bash
  node scripts/update-post.mjs --slug "react-performance-guide" --input tmp/patch-bundle.json --schema-profile tmp/schema-profile.json
  ```
Both scripts write via Sanity's HTTP Actions API (`visibility: "sync"`) and **immediately re-query Sanity (`perspective=raw`)** to verify stored fields, block counts, asset references, and `_rev`.

### Phase 13: Publish or Schedule (Only When Explicitly Authorized)
Never run without explicit user instruction to publish/schedule:
```bash
node scripts/publish-post.mjs --id post-future-cybersecurity-india --confirm
```
Or schedule via Content Releases (`v2025-02-19+`):
```bash
node scripts/publish-post.mjs --id post-future-cybersecurity-india --schedule 2026-12-30T09:00:00.000Z --confirm
```
Verify the published state by querying `perspective=published`. If publishing fails (e.g., strong reference to an unpublished category/author, or plan limits on releases), the draft remains preserved and the actionable error is reported.

### Phase 14: Final Report
Report: document `_id` (`drafts.<id>` and `<id>`), status (`draft` / `published` / `scheduled`), mapped fields & schema adaptations, uploaded asset `_id`s and CDN URLs, SEO summary, verification checks run, and any environmental limitations (e.g., missing image generator or unconfigured `BLOG_BASE_URL`).

## Compatibility & Graceful Degradation

- **No `SANITY_TOKEN` or missing write scope**: Fall back to read-only inspection or `--dry-run`, and state the required Editor token permissions.
- **No image generation capability**: Never fabricate image URLs; produce the complete blog draft without broken media and return exact image briefs/prompts for manual upload.
- **Older Sanity API version (`< v2024-05-23`)**: Scripts automatically support `--mode mutate` using `/data/mutate/{dataset}` and warn that Content Releases require `v2025-02-19+`.
- **Custom Sanity schemas**: Map strictly to discovered fields rather than forcing fields that Sanity Studio does not render.
