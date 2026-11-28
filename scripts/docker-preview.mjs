#!/usr/bin/env node
/**
 * Production launcher — the production image's entry point (see Dockerfile.prod).
 *
 * Same trusted-peer setup as scripts/docker-start.mjs (the container gateway
 * is trusted for Provider Settings), but starts `vite preview` over the
 * prebuilt bundle instead of the Vite dev server: no on-demand transform of
 * 1,408 JS files, far less memory, and the API proxies attach the same way —
 * the vite config installs them via configurePreviewServer too, as Render's
 * production deployment already proves.
 *
 * No NODE_OPTIONS heap override is set here: vite preview fits comfortably
 * in the 1 GB Railway container, and the old --max-old-space-size=4096 (a heap
 * cap larger than the container itself) must be removed from the service env.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from './pinokio-install.mjs';
import { resolveTrustedPeers } from './docker-start.mjs';

const MODULE_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(MODULE_PATH), '..');
const ROUTE_TABLE = '/proc/net/route';

function readRouteTable() {
  try {
    return readFileSync(ROUTE_TABLE, 'utf8');
  } catch {
    return '';
  }
}

async function start() {
  const trustedPeers = resolveTrustedPeers({ routeTable: readRouteTable() });
  // Set even an empty list before Vite loads .env: the resolved launcher policy
  // must remain authoritative when there is no trusted gateway.
  process.env.GEV_KEY_SETUP_TRUSTED_PEERS = trustedPeers;
  if (trustedPeers) {
    console.log(
      `[Docker] Provider Settings trusts the container gateway (${trustedPeers}).`,
    );
  } else {
    console.log(
      '[Docker] No default gateway; Provider Settings stays loopback-only.',
    );
  }

  const port = Number.parseInt(process.env.PORT, 10) || 4173;
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(
    process.execPath,
    [
      viteBin,
      'preview',
      '--host',
      '0.0.0.0',
      '--port',
      String(port),
      '--strictPort',
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => child.kill(signal));
  }
  const code = await new Promise((resolve) =>
    child.once('exit', (exitCode) => resolve(exitCode)),
  );
  console.log(`[Docker] vite preview exited with code ${code ?? 1}.`);
  process.exitCode = code ?? 1;
}

if (isDirectInvocation(process.argv[1], MODULE_PATH)) {
  start().catch((error) => {
    console.error(`[Docker] Start refused: ${error.message}`);
    process.exitCode = 1;
  });
}
