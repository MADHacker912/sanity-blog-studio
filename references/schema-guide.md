# Sanity Schema Inspection & Mapping Guide

`sanity-blog-studio` never assumes a single hardcoded schema and never silently alters a production Sanity Studio schema. Always inspect the target project before generating or mutating documents.

## 1. Schema Discovery Hierarchy

Run `node scripts/inspect-project.mjs` to discover the schema across up to four sources in priority order:

1. **Extracted Schema JSON (`--schema-file` / `schema.json` / `.sanity/schema.json`)**
   Produced by `npx sanity schema extract`. Contains exact type definitions, field names, validation rules, and array member types.
2. **Local Sanity Studio Directory (`--studio-dir` / `SANITY_STUDIO_DIR` / `sanity.config.{ts,js,mjs}`)**
   Statically inspects `defineType`, `defineField`, `defineArrayMember`, and exported schema objects to extract document types (`document`), nested objects (`object`), Portable Text array members, and reference targets (`to: [{ type }]`).
3. **Deployed Content Lake Schemas (`_.schemas.*`)**
   Queries `*[_id in path("_.schemas.**")]` (`perspective=raw`) created by `npx sanity schemas deploy`.
4. **Live Dataset Document Sampling (GROQ)**
   Queries distinct `_type` values via `array::unique(*[!(_id in path("_.**"))]._type)` and samples up to 5 recent documents per blog-related type (`post`, `blogPost`, `article`, `blog`, `author`, `category`, `tag`) from both published and draft perspectives to infer real field shapes.

## 2. Canonical vs. Custom Schema Mapping

`scripts/lib/schema-mapper.mjs` maps a canonical blog payload onto the detected target schema:

| Canonical Role | Common Field Candidates | Target Type |
| --- | --- | --- |
| Document type | `post`, `blogPost`, `article`, `blog`, `entry` | `document` |
| Title | `title`, `headline`, `name` | `string` |
| URL slug | `slug` | `slug` (`{ _type: "slug", current }`) |
| Summary / excerpt | `excerpt`, `summary`, `description`, `subtitle`, `tldr` | `text` / `string` |
| Main body | `body`, `content`, `articleBody`, `richText`, `portableText` | `array` (Portable Text) |
| Hero / cover image | `mainImage`, `heroImage`, `coverImage`, `featuredImage`, `image` | `image` |
| Author | `author`, `authors`, `writer`, `createdBy` | `reference` or `array` of `reference` |
| Categories | `categories`, `category`, `topics` | `array` of `reference` or single `reference` |
| Tags | `tags`, `keywords`, `labels` | `array` of `reference` or `array` of `string` |
| Publication date | `publishedAt`, `publishDate`, `date`, `publishedOn` | `datetime` / `date` |
| Reading time | `readingTime`, `readTime`, `estimatedReadingTime` | `number` |
| Table of contents | `tableOfContents`, `toc` | `array` of objects/strings or omitted (kept in body) |
| FAQs | `faqs`, `faq`, `faqItems` | `array` of `faqItem` or appended as Portable Text section |
| SEO fields | `seo` object (`metaTitle`/`title`, `metaDescription`/`description`, `ogImage`/`openGraphImage`, `keywords`, `canonicalUrl`, `noIndex`) or flat `seoTitle` / `seoDescription` | `object` or flat fields |

### Unmapped Fields Rule

- If the target schema lacks a dedicated top-level field (for example, `faqs` or `tableOfContents`), **do not invent undocumented top-level fields** when an existing schema was discovered. Fold FAQs, callouts, references, and section summaries cleanly into the Portable Text `body` array (when supported) and record every field adaptation in the script output report.
- If the target Sanity project has **no detected schema and no existing blog documents**, stop and explain the missing schema. Provide the bundled Studio definitions in `schemas/` (`blog-post.ts`, `author.ts`, `category.ts`, `tag.ts`), or proceed only when the user explicitly opts into `--use-canonical-schema` (for example in a new sandbox dataset).

## 3. Portable Text Capability Detection

When inspecting the body array (`of: [...]`), determine which block types and annotations exist:

- **Standard text block (`block`)**: always required (`style`, `listItem`, `level`, `children`, `markDefs`).
- **Inline image (`image`)**: supported when `{ type: "image" }` is in `of`. Map `alt` and `caption` only if present or permitted.
- **Code block (`code`)**: supported when `@sanity/code-input` (`{ type: "code" }`) is configured; otherwise fall back to clean code-formatted paragraphs or report the plugin requirement.
- **Custom objects (`callout`, `imageGallery`, `faqBlock`, `table`)**: emit native custom block objects only when detected or using the canonical schema; otherwise degrade gracefully to standard Portable Text blocks (for example, rendering callouts as styled blockquotes with a bold label prefix) so Sanity Studio never displays "Unknown block type" errors.

## 4. Reference Resolution Strategy

Before creating duplicate author, category, or tag documents:

1. Query existing documents of the detected `author`, `category`, and `tag` types.
2. Match case-insensitively by `slug.current`, `name`, or `title`.
3. Reuse existing `_id` values as `{ _type: "reference", _ref: "<existing-id>" }`.
4. Only create missing referenced documents (such as a new tag or category) when authorized or requested, and publish or keep draft state consistent with the referencing post. Remember: Sanity enforces **strong references** by default—a published post cannot reference a document that only exists as a draft unless `weak: true` is configured or the referenced document is published first.
