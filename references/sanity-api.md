# Sanity HTTP API Reference

Authoritative reference for Sanity Content Lake HTTP endpoints used by `sanity-blog-studio`. All requests use standard `fetch` without undocumented routes or client magic.

## 1. Base URLs and Versioning

- **Primary API (reads, drafts, writes, assets):**
  `https://{projectId}.api.sanity.io/{apiVersion}/...`
- **CDN API (cached published/raw read-only queries only):**
  `https://{projectId}.apicdn.sanity.io/{apiVersion}/data/query/{dataset}`
- **API Version format:** `vYYYY-MM-DD` (for example `v2025-02-19` or `v2026-03-01`).
  - `v2024-05-23` introduced `/data/actions/{dataset}`.
  - `v2025-02-19` or newer is **required** for `versions.*` IDs, release actions, custom release perspectives, and defaults queries to `perspective=published` instead of `raw`.
  - Earlier API versions return `404` on `/data/actions/{dataset}` or `400` on release actions.

## 2. Authentication

Pass the API token via HTTP Bearer authentication:

```http
Authorization: Bearer <SANITY_TOKEN>
```

Token roles in Sanity Manage (`Settings > API > Tokens`):

| Role | Allowed Operations | Notes |
| --- | --- | --- |
| **Viewer** | Read queries (`published` / `drafts` depending on dataset visibility) | Cannot write documents or upload assets |
| **Editor** | Read + create/edit/publish/delete documents and upload assets | Recommended minimum role for autonomous publishing |
| **Administrator** | Full dataset + project settings/CORS/token access | Avoid using admin tokens unless required |

Never log, echo, commit, or expose `SANITY_TOKEN` in frontend bundles.

## 3. Query API (GROQ)

- `GET https://{projectId}.api.sanity.io/{apiVersion}/data/query/{dataset}?query=...`
- `POST https://{projectId}.api.sanity.io/{apiVersion}/data/query/{dataset}` (prefer `POST` for non-trivial queries; avoids URL length limits).

### POST Rules

- JSON body accepts **only**: `query` (required), `params` (optional object without `$` prefixes on keys), and `returnQuery` (optional boolean).
- Query options such as `perspective`, `explain`, `resultSourceMap`, `tag`, and `returnQuery` are passed as **URL query parameters**. Passing `perspective` inside the JSON body returns `400 Bad Request`.

### Perspectives

| Value | Behavior | Endpoint Support |
| --- | --- | --- |
| `published` | Only published documents (default in `v2025-02-19+`) | API & CDN |
| `drafts` | Overlays `drafts.*` onto published documents | API only (requires auth) |
| `raw` | Returns published, `drafts.*`, and `versions.*` side-by-side | API & CDN |
| `<releaseId>,drafts` | Ordered perspective stack | API only (`v2025-02-19+`) |

## 4. Actions API (Preferred for Document Lifecycle)

Endpoint: `POST https://{projectId}.api.sanity.io/{apiVersion}/data/actions/{dataset}`

All actions in one request run in a single atomic transaction. You **cannot** mix `sanity.action.document.*`, `sanity.action.document.version.*`, and `sanity.action.release.*` in the same request. Every action rejects unrecognized fields with `400 Bad Request`.

### Top-level Request Body

```json
{
  "actions": [],
  "dryRun": false,
  "visibility": "sync",
  "skipCrossDatasetReferenceValidation": false
}
```

Use `"visibility": "sync"` whenever immediate read-back verification follows the write.

### Document Actions

1. **Create draft** (`sanity.action.document.create`):
   ```json
   {
     "actionType": "sanity.action.document.create",
     "publishedId": "post-zero-trust-india",
     "ifExists": "fail",
     "document": {
       "_id": "drafts.post-zero-trust-india",
       "_type": "post",
       "title": "..."
     }
   }
   ```
   `document._id` must start with `drafts.` or `versions.<release>.` and end with `publishedId`.

2. **Edit draft** (`sanity.action.document.edit`):
   ```json
   {
     "actionType": "sanity.action.document.edit",
     "publishedId": "post-zero-trust-india",
     "versionId": "drafts.post-zero-trust-india",
     "patch": {
       "set": { "title": "Updated Title" },
       "unset": ["obsoleteField"]
     }
   }
   ```
   Unlike Mutations API patches, `patch` has **no** `id` property (`versionId` identifies the target).

3. **Publish draft** (`sanity.action.document.publish`):
   ```json
   {
     "actionType": "sanity.action.document.publish",
     "publishedId": "post-zero-trust-india",
     "versionId": "drafts.post-zero-trust-india",
     "ifVersionRevisionId": "<optional-draft-rev>",
     "ifPublishedRevisionId": "<optional-published-rev>"
   }
   ```

4. **Unpublish** (`sanity.action.document.unpublish`):
   ```json
   {
     "actionType": "sanity.action.document.unpublish",
     "publishedId": "post-zero-trust-india",
     "versionId": "drafts.post-zero-trust-india"
   }
   ```

5. **Delete** (`sanity.action.document.delete`):
   ```json
   {
     "actionType": "sanity.action.document.delete",
     "publishedId": "post-zero-trust-india",
     "includeDrafts": ["drafts.post-zero-trust-india"]
   }
   ```

### Scheduled Publishing via Content Releases (`v2025-02-19+`)

Legacy `/schedules` and `@sanity/scheduled-publishing` are deprecated. Modern scheduled publishing uses three sequential Actions API transactions (never combined in one request):

1. `sanity.action.release.create` (`releaseId`, `metadata: { title, releaseType: "scheduled", intendedPublishAt }`)
2. `sanity.action.document.version.create` (`publishedId`, `versionId: "versions.<releaseId>.<publishedId>"`, `baseId: "drafts.<publishedId>"`)
3. `sanity.action.release.schedule` (`releaseId`, `publishAt: "<ISO-8601 UTC>"`)

Note: Content Releases require a Sanity plan that includes Content Releases / Scheduled Drafts. If the project plan rejects release creation (402/403), keep the draft intact and report the plan limitation clearly.

## 5. Mutations API (Fallback / Asset Metadata / Batch Operations)

Endpoint: `POST https://{projectId}.api.sanity.io/{apiVersion}/data/mutate/{dataset}?returnDocuments=true&visibility=sync`

Supports `create`, `createOrReplace`, `createIfNotExists`, `patch` (`id`, optional `ifRevisionID`, `set`, `setIfMissing`, `unset`, `inc`, `dec`, `insert`), and `delete` (`id` or `query`). Use this when targeting API versions older than `v2024-05-23` or updating `sanity.imageAsset` metadata directly.

## 6. Assets API

- **Upload raw binary image:**
  `POST https://{projectId}.api.sanity.io/{apiVersion}/assets/images/{dataset}?filename=...&title=...&description=...&label=...`
  - `Content-Type`: actual image MIME type (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/svg+xml`).
  - Body: raw binary bytes.
- **Upload from public HTTPS URL:**
  `POST https://{projectId}.api.sanity.io/{apiVersion}/assets/images/{dataset}/from-url`
  - `Content-Type`: `application/json`
  - Body: `{ "url": "https://...", "filename": "hero.png" }`
  - Max size: 50 MiB.

Response returns `{ "document": { "_id": "image-...", "_type": "sanity.imageAsset", "url": "https://cdn.sanity.io/...", "sha1hash": "...", "metadata": { "dimensions": { "width", "height", "aspectRatio" }, "lqip", "palette" } } }`.

## 7. Error Handling

Inspect structured fields (`statusCode`, `error`, `message`, `details`, `traceId`) rather than brittle message substrings:

| Status | Meaning | Action |
| --- | --- | --- |
| `400` | Invalid GROQ syntax, unknown action field, unsupported API version/perspective | Fix request payload or version; do not retry unchanged |
| `401` | Missing or invalid token | Verify `SANITY_TOKEN` |
| `403` | Token role lacks permission or feature unavailable on plan | Use Editor+ token or report plan/permission block |
| `404` | Dataset, endpoint, or document not found | Verify `SANITY_PROJECT_ID`, `SANITY_DATASET`, and `SANITY_API_VERSION` |
| `409` | Document/release already exists or `ifVersionRevisionId` / `ifRevisionID` mismatch | Re-read document state before retrying |
| `429` / `500` / `503` | Rate limit or transient backend failure | Retry with exponential backoff and jitter |
