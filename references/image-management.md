# Visual Planning & Sanity Image Management Guide

Visual assets transform long-form technical and editorial posts into scannable, authoritative publications. Every image embedded in Sanity must exist as a verified `sanity.imageAsset` reference—never a temporary local path or placeholder URL.

## 1. Visual Planning Matrix

Before generating or sourcing images (Phase 5), produce a **Visual Asset Plan** covering each visual's role, placement, concept, aspect ratio, accessibility text, and acquisition method.

| Asset Role | Recommended Placement | Aspect Ratio | Typical Target |
| --- | --- | --- | --- |
| **Hero / Main Image** | Top of article (`mainImage`) | `16:9` (or `3:2`) | Editorial focal visual capturing the core thesis without cluttered text |
| **Open Graph / Social Image** | `seo.ogImage` (reuse hero if 16:9/1.91:1 or dedicated card) | `16:9` (`1200x630` crop-friendly) | High-contrast social preview card |
| **Technical / Architecture Diagram** | Inside core architecture/workflow H2 section | `16:9` or `4:3` | Clean layered system flow, clean geometry, minimal crisp labels or clean SVG |
| **Comparison / Process Illustration** | Inside comparison or step-by-step section | `16:9` or `3:2` | Distinct visual contrast between states/stages |
| **Section Editorial Illustration** | Between dense narrative sections (`500+` words apart) | `3:2` or `4:3` | Contextually grounded visual metaphor matching editorial palette |
| **Image Gallery** | `imageGallery` block or sequential captioned images | Uniform (`16:9` or `4:3`) | Multi-step hardware build, UI walkthrough, or visual case study |

### Visual Plan Record Schema

Each planned visual should record:

1. **Purpose**: Why this image helps the reader comprehend the section.
2. **Placement**: `mainImage`, `seo.ogImage`, or exact `afterHeading` inside the body.
3. **Visual Concept**: Subject, composition, color harmony, lighting, style (editorial illustration, minimalist architectural diagram, realistic studio photography—never generic glowing neon brains or cliché robot hands).
4. **Aspect Ratio**: `16:9`, `3:2`, `4:3`, or `1:1`.
5. **Caption & Alt Text**: Concise, descriptive `alt` text (`<= 125` chars) for screen readers and an informative editorial `caption` adding context beyond repeating the heading.
6. **Source Strategy**: `"generate"` (AI image generation), `"diagram"` (deterministic clean SVG diagram rendered and uploaded), or `"source"` (verified user-supplied file or licensed HTTPS asset).

## 2. Portable Generation & Fallback Strategy

Different AI agent environments expose different tools:

1. **Agent-native image tool (Preferred when available):**
   Use the host agent's image generation tool (for example `generate_image` or an MCP image server), save or download the generated PNG/JPEG/WebP locally into a temporary directory (covered by `.gitignore`, e.g., `tmp/` or `generated-assets/`), inspect it visually if supported, then upload via:
   ```bash
   node scripts/upload-image.mjs --file tmp/hero.png --filename hero.png --title "..." --alt "..."
   ```
2. **Configured external provider API (Optional script fallback):**
   If the agent has no native image tool, `scripts/upload-image.mjs --generate` supports `OPENAI_API_KEY` or `GEMINI_API_KEY` when explicitly configured in environment variables.
3. **Deterministic SVG technical diagrams:**
   For clean architecture diagrams or process flows where AI raster text is unreliable, generate a crisp, self-contained SVG (verified valid XML with explicit `viewBox`, high-contrast readable typography, and generous whitespace) and upload it to Sanity (`image/svg+xml`) or rasterize if the target frontend requires PNG/WebP.
4. **Graceful limitation reporting (Mandatory if unavailable):**
   If neither an agent image tool, configured API key, nor user-supplied image exists:
   - **Never** invent `https://example.com/...`, Unsplash guesses, or local `/tmp/...` strings as Sanity image URLs.
   - Save the rest of the blog draft cleanly without broken references, output the complete Visual Asset Plan (including ready-to-run prompts, placement, alt text, and captions), and report the missing image-generation capability clearly so the user can attach assets later.

## 3. Upload, Deduplication, and Asset Metadata

`scripts/upload-image.mjs`:

- Validates file existence, non-zero byte length, and real image magic bytes (`PNG`, `JPEG`, `WebP`, `GIF`, `AVIF`, or valid `<svg>`).
- Computes SHA-1 hash and checks Sanity (`*[_type == "sanity.imageAsset" && sha1hash == $sha1][0]`) when `--dedupe` is enabled (on by default) so retries reuse existing identical assets instead of duplicating storage.
- Uploads binary bytes directly to `POST /assets/images/{dataset}` with `filename`, `title`, `description`, and `label`, or fetches public HTTPS URLs via `POST /assets/images/{dataset}/from-url`.
- Returns a ready-to-embed Sanity image object:
  ```json
  {
    "_type": "image",
    "asset": {
      "_type": "reference",
      "_ref": "image-..."
    },
    "alt": "...",
    "caption": "..."
  }
  ```

## 4. Visual Quality Rules

- Maintain consistent color temperature and editorial art direction across every visual in a single article.
- Never place large illegible AI-rendered paragraphs inside raster images; keep raster visuals clean and put detailed annotations in `caption` or structured SVG.
- Set meaningful `alt` text on every image; `validate-content.mjs` fails or warns on missing `alt` text or raw local paths.
- Use `hotspot` and `crop` defaults responsibly when an image subject is off-center so responsive frontend crops preserve the focal region.
