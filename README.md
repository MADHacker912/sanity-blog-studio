# Sanity Autonomous Blog Studio (`sanity-blog-studio`)

An autonomous, production-quality **Agent Skill** built to the [Agent Skills](https://agentskills.io/) open specification that integrates directly with **Sanity Content Lake** over its official HTTP APIs. It enables AI agents to turn natural-language prompts into structured, illustrated, SEO-optimized Sanity blog posts—with schema introspection, Portable Text conversion, asset management, duplicate prevention, read-back verification, and draft-first publishing safeguards.

---

## Features

- **Schema Discovery & Adaptive Mapping**: Inspects `schema.json` (`sanity schema extract`), local Sanity Studio `.ts`/`.js` schemas (`defineType`/`defineField`), deployed `_.schemas.*` documents, and live dataset GROQ samples—mapping posts cleanly onto your actual fields without silently modifying production schemas.
- **Portable Text Engine**: Converts structured Markdown and directives into valid Sanity Portable Text arrays (`block`, `span`, `strong`/`em`/`code`/`underline`/`strike-through`, external `link` & `internalLink` `markDefs`, nested ordered/unordered lists, `@sanity/code-input` blocks with filenames/highlights, callouts, images, and image galleries), and gracefully adapts custom blocks when a target schema omits them.
- **Visual Planning & Asset Pipeline**: Validates image magic bytes, deduplicates uploads via SHA-1 hashes against `sanity.imageAsset`, uploads binary images or verified HTTPS URLs via Sanity's Assets API, and integrates cleanly with host-agent image generation tools (or optional `OPENAI_API_KEY` / `GEMINI_API_KEY`) without ever fabricating fake URLs.
- **Natural SEO & Quality Control**: Validates title/meta bounds, URL slugs, duplicate slugs, heading hierarchy, accessibility `alt` text, keyword balance (anti-stuffing), internal link references, and schema compatibility before touching Sanity.
- **Draft-First Safety & Explicit Publishing**: Defaults to `drafts.<id>`, verifies every write by reading the document back from Sanity (`visibility: "sync"` + GROQ check), preserves drafts on error, requires explicit `--confirm` authorization to publish/unpublish/schedule, and supports modern Content Releases (`v2025-02-19+`).
- **Zero Runtime Dependencies**: Built purely with Node.js 20+ built-in APIs (`fetch`, `node:fs`, `node:crypto`, `node:test`) so any compatible agent can run scripts immediately without `npm install`.

---

## Architecture

```text
sanity-blog-studio/
├── SKILL.md                     # Agent Skills entry point & 14-phase workflow
├── README.md
├── LICENSE                      # MIT
├── .env.example                 # Environment template (never commit .env)
├── package.json
├── references/                  # On-demand technical guides
│   ├── sanity-api.md            # Query, Actions, Mutations, Assets, Releases HTTP specs
│   ├── schema-guide.md          # Schema discovery & adaptive field mapping rules
│   ├── portable-text.md         # Portable Text spec, annotations, custom objects
│   ├── image-management.md      # Visual planning matrix & upload/fallback protocol
│   ├── seo-guide.md             # Natural SEO, Open Graph, internal links, JSON-LD
│   └── publishing-workflow.md   # 14-phase pipeline, recovery & authorization gates
├── scripts/
│   ├── lib/
│   │   ├── cli-utils.mjs        # Arg parsing, JSON stdout, secret redaction, exit codes
│   │   ├── config.mjs           # .env loading & Sanity config validation
│   │   ├── sanity-client.mjs    # HTTP client (retry/backoff, Query/Actions/Mutate/Assets)
│   │   ├── portable-text.mjs    # Markdown -> Portable Text parser, adapter & validator
│   │   ├── schema-mapper.mjs    # Schema extraction, inference & field mapping
│   │   └── content-validator.mjs# Pre-write quality control checks
│   ├── validate-config.mjs      # Config & optional live token/dataset verification
│   ├── inspect-project.mjs      # Schema discovery & existing taxonomy listing
│   ├── query-content.mjs        # Safe GROQ querying for posts, taxonomies, slug checks
│   ├── upload-image.mjs         # Binary/URL image upload with SHA-1 deduplication
│   ├── validate-content.mjs     # Standalone bundle & remote reference validator
│   ├── create-post.mjs          # Idempotent draft creation + read-back verification
│   ├── update-post.mjs          # Partial updates, appending markdown, inserting visuals
│   ├── publish-post.mjs         # Explicit --confirm publish, unpublish & release schedule
│   └── validate-skill.mjs       # SKILL.md spec, syntax & secret-leak checker
├── schemas/                     # Production Sanity Studio v3/v4 TypeScript schemas
│   ├── blog-post.ts
│   ├── author.ts
│   ├── category.ts
│   ├── tag.ts
│   └── index.ts
├── templates/                   # Structured editorial blueprints
│   ├── technical-blog.json
│   ├── tutorial-blog.json
│   ├── editorial-blog.json
│   └── news-blog.json
└── tests/                       # Executable unit & gated live integration tests
    ├── configuration-tests.test.mjs
    ├── portable-text-tests.test.mjs
    ├── content-validation-tests.test.mjs
    ├── schema-and-workflow-tests.test.mjs
    └── integration-tests.test.mjs
```

---

## Requirements

- **Node.js 20+** (tested on Node 26.14.0)
- A **Sanity.io** project and dataset
- A Sanity API **Robot Token** (Editor role recommended for creating/updating/publishing drafts and uploading assets; Viewer role suffices for read-only inspection)

---

## Installation

Install into your AI agent's skills directory (for example `~/.agents/skills/sanity-blog-studio` or `.claude/skills/sanity-blog-studio`):

```bash
git clone https://github.com/MADHacker912/sanity-blog-studio.git ~/.agents/skills/sanity-blog-studio
```

Verify installation and syntax:

```bash
cd ~/.agents/skills/sanity-blog-studio
npm run check
```

---

## Configuration & Sanity Setup

1. Copy `.env.example` to `.env` (in your project workspace or pass `--env-file /path/to/.env`):

   ```bash
   cp .env.example .env
   ```

2. Set your Sanity variables in `.env`:

   ```dotenv
   SANITY_PROJECT_ID=your8chr
   SANITY_DATASET=production
   SANITY_API_VERSION=2025-02-19
   SANITY_TOKEN=sk...
   ```

   - **Getting a token**: In [Sanity Manage](https://www.sanity.io/manage), open your project -> **API** -> **Tokens** -> **Add API token**, select **Editor** permissions, and store it only in `.env` or secret environment variables.
   - **API Version**: Use `2025-02-19` or later to enable Sanity's modern Actions API, explicit `published` perspective defaults, and Content Releases.

3. **Setting up schemas (for new projects)**:
   If your Sanity Studio project does not yet have blog schemas, copy `schemas/*.ts` into your Studio's schema folder, install `@sanity/code-input` if using code blocks (`npm i @sanity/code-input`), and register `schemaTypes` in `sanity.config.ts`.

4. Validate your configuration and remote connectivity:

   ```bash
   node scripts/validate-config.mjs --verify-remote
   ```

---

## Usage Examples

### 1. Inspect Your Sanity Project Schema

```bash
node scripts/inspect-project.mjs --out tmp/schema-profile.json
```

If your Sanity Studio lives in a local directory:

```bash
node scripts/inspect-project.mjs --studio-dir ../my-sanity-studio --out tmp/schema-profile.json
```

### 2. Query Existing Posts & Taxonomies (Internal Links & Deduplication)

```bash
node scripts/query-content.mjs --type post --limit 20
node scripts/query-content.mjs --type author --perspective published
```

### 3. Upload Visual Assets

```bash
node scripts/upload-image.mjs \
  --file tmp/cybersecurity-india-hero.png \
  --filename cybersecurity-india-hero.png \
  --title "Future of Cybersecurity in India Hero" \
  --alt "Clean architectural network topology illustrating India's critical digital infrastructure" \
  --caption "Zero-trust identity verification across banking and UPI rails."
```

### 4. Validate & Create a Blog Draft

```bash
node scripts/validate-content.mjs \
  --input tmp/cybersecurity-post.json \
  --schema-profile tmp/schema-profile.json \
  --check-remote

node scripts/create-post.mjs \
  --input tmp/cybersecurity-post.json \
  --schema-profile tmp/schema-profile.json
```

Preview mapped payloads without mutating Sanity:

```bash
node scripts/create-post.mjs --input tmp/cybersecurity-post.json --dry-run
```

### 5. Update an Existing Article (e.g., Add Illustrations or Sections)

```bash
node scripts/update-post.mjs \
  --slug "react-performance-guide" \
  --insert-images tmp/new-illustrations.json
```

### 6. Publish or Schedule (Requires Explicit `--confirm`)

```bash
# Immediate publish (with read-back verification)
node scripts/publish-post.mjs --id post-future-of-cybersecurity-in-india --confirm

# Schedule via Content Releases (requires v2025-02-19+ and Sanity plan support)
node scripts/publish-post.mjs \
  --id post-future-of-cybersecurity-in-india \
  --schedule 2026-12-30T09:00:00.000Z \
  --confirm
```

---

## Visual Generation Requirements

- When run inside an AI agent with native image-generation capabilities, the agent generates custom editorial illustrations/diagrams locally, uploads them via `scripts/upload-image.mjs`, and embeds the returned `sanity.imageAsset` `_ref`.
- In headless environments without native agent image tools, `scripts/upload-image.mjs --generate` optionally supports `OPENAI_API_KEY` or `GEMINI_API_KEY`.
- If neither is available, the skill refuses to invent fake or placeholder URLs and clearly reports the visual prompts needed for manual asset attachment.

---

## Testing

Run unit, Portable Text, schema-mapping, mocked HTTP workflow, and `SKILL.md` validation tests:

```bash
npm run check
```

Run live Sanity integration tests explicitly against a **non-production** dataset:

```bash
SANITY_INTEGRATION_TEST=1 \
SANITY_PROJECT_ID=your8chr \
SANITY_TEST_DATASET=staging \
SANITY_TOKEN=sk... \
npm run test:integration
```

`tests/integration-tests.test.mjs` skips automatically when integration credentials are unset and blocks running against `production` unless `SANITY_ALLOW_PROD_TEST=1` is explicitly provided.

---

## Troubleshooting

| Error / Exit Code | Cause | Resolution |
| --- | --- | --- |
| Exit `2` (Invalid Input) | Bad CLI flags, failed content QC, or missing `--confirm` on publish | Fix reported validation error or pass explicit authorization |
| Exit `3` (Config / Auth) | Missing `SANITY_PROJECT_ID`/`SANITY_TOKEN`, `401`, or `403` | Verify `.env` and ensure token has Editor role |
| Exit `4` (Not Found) | Unknown document ID, slug, dataset, or file path | Run `query-content.mjs` to inspect existing IDs |
| Exit `5` (Conflict) | Duplicate slug/ID or `_rev` mismatch (`409`) | Use `update-post.mjs` or `--if-exists update` |
| Exit `6` (API Error) | Transient network or server failure after retries | Check Sanity status and `traceId` in JSON error output |

---

## Security Considerations

- Never commit `.env` or hardcode `SANITY_TOKEN` in scripts, templates, or frontend code.
- Never expose write-scoped Sanity tokens in browser code.
- `scripts/lib/cli-utils.mjs` redacts `SANITY_TOKEN` and `sk...` patterns from stdout/stderr diagnostics.
- `scripts/validate-skill.mjs` scans repository files for accidental API key literals.

---

## Known Limitations

- **Content Releases / Scheduling**: Sanity Content Releases require API version `v2025-02-19+` and a Sanity plan that includes Content Releases / Scheduled Drafts. On Free plans, drafts and immediate publishing work, while release scheduling returns `402`/`403` and preserves the draft.
- **Image Generation**: Requires either an AI agent host with image generation tools, an explicitly configured `OPENAI_API_KEY` / `GEMINI_API_KEY`, or user-supplied image files/URLs.
- **Schema Introspection Without Local Studio or Deployed Schema**: If a dataset has zero documents and no `_.schemas.*` / `schema.json` / Studio directory, field shapes cannot be inferred remotely; the skill reports the missing schema and provides `schemas/*.ts` (or allows explicit `--use-canonical-schema` for new projects).

---

## License

MIT — see [LICENSE](LICENSE).
