#!/usr/bin/env node
import { EXIT_CODES, emitJson, handleCliError, logDiagnostic, parseCliArgs } from './lib/cli-utils.mjs';
import { loadSanityConfig } from './lib/config.mjs';
import { SanityClient } from './lib/sanity-client.mjs';

const HELP = `Usage: node scripts/validate-config.mjs [OPTIONS]

Validates Sanity environment configuration without leaking secrets.

Options:
  --env-file PATH     Load additional variables from a specific .env file
  --verify-remote     Verify live connectivity and token access against Sanity API
  --no-require-token  Allow missing SANITY_TOKEN (read-only public dataset check)
  -h, --help          Show this help message

Exit codes:
  0  Configuration valid (and remote check passed if requested)
  2  Invalid CLI usage
  3  Missing or invalid configuration / authentication failure
  6  Network or Sanity API error
`;

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help', 'verify-remote', 'require-token'],
  });

  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  const requireToken = flags['require-token'] ?? true;
  const result = loadSanityConfig({
    envFile: flags['env-file'],
    requireToken,
  });

  const secrets = result.config.token ? [result.config.token] : [];

  if (!result.valid) {
    emitJson({
      ok: false,
      valid: false,
      errors: result.errors,
      warnings: result.warnings,
      config: result.safeSummary,
    });
    process.exitCode = EXIT_CODES.CONFIG_ERROR;
    return;
  }

  let remoteStatus = null;
  if (flags['verify-remote']) {
    logDiagnostic('INFO', `Verifying Sanity dataset "${result.config.dataset}" on project "${result.config.projectId}"...`, secrets);
    const client = new SanityClient(result.config);
    const publishedCountRes = await client.query('count(*[!(_id in path("_.**"))])', {}, { perspective: 'published' });

    let draftsAccessible = false;
    if (result.config.token) {
      try {
        await client.query('count(*[_id in path("drafts.**")])', {}, { perspective: 'drafts' });
        draftsAccessible = true;
      } catch (err) {
        if (err.statusCode === 401 || err.statusCode === 403) {
          throw err;
        }
        throw err;
      }
    }

    remoteStatus = {
      reachable: true,
      publishedDocumentCount: publishedCountRes.result ?? 0,
      draftsPerspectiveAccessible: draftsAccessible,
      queryMs: publishedCountRes.ms,
    };
  }

  emitJson({
    ok: true,
    valid: true,
    warnings: result.warnings,
    config: result.safeSummary,
    ...(remoteStatus ? { remote: remoteStatus } : {}),
  });
}

main().catch((err) => {
  process.exitCode = handleCliError(err);
});
