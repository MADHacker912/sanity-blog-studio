#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CliUsageError, EXIT_CODES, emitJson, handleCliError, logDiagnostic, parseCliArgs } from './lib/cli-utils.mjs';
import { requireValidSanityConfig } from './lib/config.mjs';
import { SanityClient } from './lib/sanity-client.mjs';

const HELP = `Usage: node scripts/upload-image.mjs [OPTIONS]

Validates and uploads an image to Sanity Assets API, returning a Sanity image reference object.

Source options (choose one):
  --file PATH            Upload a local image file (PNG, JPEG, WebP, GIF, AVIF, SVG)
  --url HTTPS_URL        Upload an image from a verified public HTTPS URL
  --generate             Generate an image using configured OPENAI_API_KEY or GEMINI_API_KEY

Metadata options:
  --prompt TEXT          Prompt for --generate
  --aspect-ratio RATIO   16:9 | 3:2 | 4:3 | 1:1 (default: 16:9)
  --filename NAME        Override stored Sanity asset filename
  --title TEXT           Asset title metadata in Sanity Media
  --description TEXT     Asset description metadata
  --label TEXT           Asset label
  --alt TEXT             Accessibility alt text returned in the Sanity image object
  --caption TEXT         Editorial caption returned in the Sanity image object
  --no-dedupe            Skip SHA-1 deduplication check against existing Sanity assets
  --dry-run              Validate image and compute hash without uploading to Sanity
  --env-file PATH        Optional .env path
  -h, --help             Show this help message
`;

/**
 * Inspects buffer magic bytes to determine real image MIME type and extension.
 */
export function detectImageType(buffer, filePath = '') {
  if (!buffer || buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // GIF: GIF87a or GIF89a
  const head6 = buffer.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { mimeType: 'image/gif', ext: 'gif' };
  }
  // WebP: RIFF....WEBP
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  // AVIF: ....ftypavif
  if (buffer.subarray(4, 12).toString('ascii') === 'ftypavif') {
    return { mimeType: 'image/avif', ext: 'avif' };
  }
  // SVG text check
  const headText = buffer.subarray(0, 512).toString('utf8').trimStart();
  if ((headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) &&
      !/<script\b/i.test(buffer.toString('utf8'))) {
    return { mimeType: 'image/svg+xml', ext: 'svg' };
  }

  // Fallback reject unknown binary or dangerous SVG with <script>
  if (filePath.toLowerCase().endsWith('.svg') && /<script\b/i.test(buffer.toString('utf8'))) {
    throw new CliUsageError('SVG contains <script> tag and was rejected for security.');
  }
  return null;
}

async function generateImageViaConfiguredProvider({ prompt, aspectRatio, config }) {
  if (!prompt || !prompt.trim()) {
    throw new CliUsageError('--prompt is required when using --generate.');
  }

  if (config.openAiApiKey) {
    const sizeMap = {
      '16:9': '1536x1024',
      '3:2': '1536x1024',
      '4:3': '1536x1024',
      '1:1': '1024x1024',
    };
    const resp = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.openAiApiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-image-1',
        prompt,
        size: sizeMap[aspectRatio] || '1536x1024',
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(`OpenAI image generation failed (${resp.status}): ${data?.error?.message || 'Unknown error'}`);
    }
    const b64 = data?.data?.[0]?.b64_json;
    if (b64) return { buffer: Buffer.from(b64, 'base64'), provider: 'openai', filename: 'generated-image.png' };
    const url = data?.data?.[0]?.url;
    if (url) {
      const imgResp = await fetch(url);
      if (!imgResp.ok) throw new Error(`Failed downloading generated image (${imgResp.status}).`);
      return { buffer: Buffer.from(await imgResp.arrayBuffer()), provider: 'openai', filename: 'generated-image.png' };
    }
    throw new Error('OpenAI image generation returned no image data.');
  }

  if (config.geminiApiKey) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${encodeURIComponent(config.geminiApiKey)}`;
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instances: [{ prompt }],
        parameters: { sampleCount: 1, aspectRatio: aspectRatio || '16:9' },
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(`Gemini Imagen generation failed (${resp.status}): ${data?.error?.message || 'Unknown error'}`);
    }
    const b64 = data?.predictions?.[0]?.bytesBase64Encoded;
    if (!b64) throw new Error('Gemini Imagen returned no image bytes.');
    return { buffer: Buffer.from(b64, 'base64'), provider: 'gemini', filename: 'generated-image.png' };
  }

  const err = new Error(
    'Image generation capability is unavailable: neither OPENAI_API_KEY nor GEMINI_API_KEY is configured, and no local image --file or --url was supplied.'
  );
  err.exitCode = EXIT_CODES.CONFIG_ERROR;
  err.hint = 'Use the host AI agent image-generation tool and pass --file <local-path>, or configure OPENAI_API_KEY / GEMINI_API_KEY.';
  throw err;
}

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help', 'generate', 'dedupe', 'dry-run'],
  });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  const modes = [Boolean(flags.file), Boolean(flags.url), Boolean(flags.generate)].filter(Boolean).length;
  if (modes !== 1) {
    throw new CliUsageError('Specify exactly one source: --file PATH, --url HTTPS_URL, or --generate.');
  }

  const dryRun = Boolean(flags['dry-run']);
  const dedupe = flags.dedupe ?? true;
  const { config } = requireValidSanityConfig({
    envFile: flags['env-file'],
    requireToken: !dryRun,
  });
  const secrets = [config.token, config.openAiApiKey, config.geminiApiKey].filter(Boolean);
  const client = new SanityClient(config);

  let uploadRes = null;
  let sha1 = null;
  let detected = null;
  let filename = flags.filename || null;
  let deduplicated = false;
  let providerUsed = null;

  if (flags.url) {
    let parsedUrl;
    try {
      parsedUrl = new URL(flags.url);
    } catch {
      throw new CliUsageError(`Invalid --url "${flags.url}".`);
    }
    if (parsedUrl.protocol !== 'https:') {
      throw new CliUsageError('--url must use https:// for secure asset ingestion.');
    }
    filename = filename || path.basename(parsedUrl.pathname) || 'remote-image.jpg';
    if (dryRun) {
      emitJson({ ok: true, dryRun: true, mode: 'from-url', url: flags.url, filename });
      return;
    }
    logDiagnostic('INFO', `Uploading image from HTTPS URL into Sanity dataset "${config.dataset}"...`, secrets);
    uploadRes = await client.uploadImageFromUrl(flags.url, { filename });
  } else {
    let buffer;
    if (flags.generate) {
      const gen = await generateImageViaConfiguredProvider({
        prompt: flags.prompt,
        aspectRatio: flags['aspect-ratio'] || '16:9',
        config,
      });
      buffer = gen.buffer;
      providerUsed = gen.provider;
      filename = filename || gen.filename;
    } else {
      const resolvedFile = path.resolve(flags.file);
      if (!fs.existsSync(resolvedFile)) {
        const err = new Error(`Image file not found: ${resolvedFile}`);
        err.exitCode = EXIT_CODES.NOT_FOUND;
        throw err;
      }
      buffer = fs.readFileSync(resolvedFile);
      filename = filename || path.basename(resolvedFile);
    }

    detected = detectImageType(buffer, filename);
    if (!detected) {
      throw new CliUsageError('Unsupported or corrupt image file (expected PNG, JPEG, WebP, GIF, AVIF, or safe SVG).');
    }

    sha1 = crypto.createHash('sha1').update(buffer).digest('hex');

    if (dryRun) {
      emitJson({
        ok: true,
        dryRun: true,
        mode: flags.generate ? 'generate' : 'file',
        filename,
        mimeType: detected.mimeType,
        bytes: buffer.length,
        sha1hash: sha1,
      });
      return;
    }

    if (dedupe) {
      const existingRes = await client.query(
        '*[_type == "sanity.imageAsset" && sha1hash == $sha1][0]{ _id, _type, url, originalFilename, mimeType, size, sha1hash, metadata { dimensions } }',
        { sha1 },
        { perspective: 'raw' }
      );
      if (existingRes.result?._id) {
        uploadRes = { document: existingRes.result, warnings: [] };
        deduplicated = true;
        logDiagnostic('INFO', `Reusing existing identical Sanity image asset ${existingRes.result._id} (SHA-1 match).`, secrets);
      }
    }

    if (!uploadRes) {
      logDiagnostic('INFO', `Uploading ${filename} (${buffer.length} bytes, ${detected.mimeType}) to Sanity...`, secrets);
      uploadRes = await client.uploadImageBuffer(buffer, {
        contentType: detected.mimeType,
        filename,
        title: flags.title,
        description: flags.description,
        label: flags.label,
      });
    }
  }

  const doc = uploadRes?.document;
  if (!doc?._id) {
    const err = new Error('Sanity Assets API did not return an asset document _id.');
    err.exitCode = EXIT_CODES.API_ERROR;
    throw err;
  }

  const sanityImage = {
    _type: 'image',
    asset: {
      _type: 'reference',
      _ref: doc._id,
    },
    ...(flags.alt ? { alt: flags.alt } : {}),
    ...(flags.caption ? { caption: flags.caption } : {}),
  };

  emitJson({
    ok: true,
    deduplicated,
    ...(providerUsed ? { generatedBy: providerUsed } : {}),
    assetDocument: {
      _id: doc._id,
      _type: doc._type,
      url: doc.url,
      originalFilename: doc.originalFilename || filename,
      mimeType: doc.mimeType || detected?.mimeType || null,
      size: doc.size ?? null,
      sha1hash: doc.sha1hash || sha1,
      dimensions: doc.metadata?.dimensions ?? null,
    },
    sanityImage,
    warnings: uploadRes?.warnings ?? [],
  });
}

const isEntry = process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isEntry) {
  main().catch((err) => {
    process.exitCode = handleCliError(err);
  });
}
