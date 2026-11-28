#!/usr/bin/env node
/**
 * Bake the CelesTrak disk cache at image build time.
 *
 * The satellites proxy (server/providers/space/celestrak.js) reads
 * `.gev-cache/celestrak-<group>.json` and `.gev-cache/celestrak-satcat-<group>.json`
 * as `{ at: epochMs, body: string }`. Baking those files into the image means
 * the first request after a deploy serves from cache instead of waiting on
 * CelesTrak — which some hosts' egress cannot reach at all (Render and
 * Railway both returned 502 "celestrak fetch failed" for hours).
 *
 * TLEs age slowly, so a baked cache is a snapshot from build time, not live
 * data — but the proxy still refreshes it in the background once the
 * container runs (TLE TTL 6 h, SATCAT TTL 24 h), so a stale bake self-heals
 * and a failed bake is never fatal: the proxy falls back to live fetches.
 * Exits 1 only when nothing at all could be baked, so the Dockerfile can
 * keep building without a cache rather than fail the whole image.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from './pinokio-install.mjs';
import {
  celestrakSatcatUrl,
  celestrakTleUrl,
} from '../src/data/spaceProviderRequests.js';

const MODULE_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(MODULE_PATH), '..');
const CACHE_DIR = path.join(ROOT, '.gev-cache');
const USER_AGENT =
  'gods-eye-view-celestrak-proxy/1.0 (+https://github.com/bilawalsidhu/gods-eye-view)';
const FETCH_TIMEOUT_MS = 20000;
/** The largest group (`active`) measures ~2.7 MB; this bounds a runaway body. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const CONCURRENCY = 4;

/** The satellites layer's core groups (server/providers/space/celestrak.js). */
const CORE_GROUPS = [
  'stations',
  'visual',
  'gps-ops',
  'glo-ops',
  'galileo',
  'geo',
  'resource',
  'weather',
  'planet',
  'sar',
  'science',
];
const TLE_GROUPS = [...CORE_GROUPS, 'starlink', 'active'];

async function fetchBody(url) {
  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'User-Agent': USER_AGENT },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  if (body.length > MAX_RESPONSE_BYTES)
    throw new Error(`response too large (${body.length} bytes)`);
  return body;
}

async function bakeOne(job) {
  try {
    const body = await fetchBody(job.url);
    if (!job.validate(body)) throw new Error(job.invalid);
    await writeFile(
      path.join(CACHE_DIR, job.fileName),
      JSON.stringify({ at: Date.now(), body }),
    );
    console.log(`[bake] ${job.fileName}: ok (${body.length} bytes)`);
    return true;
  } catch (error) {
    console.warn(`[bake] ${job.fileName}: FAILED (${error.message})`);
    return false;
  }
}

async function main() {
  await mkdir(CACHE_DIR, { recursive: true });
  const jobs = [
    ...TLE_GROUPS.map((group) => ({
      fileName: `celestrak-${group}.json`,
      url: celestrakTleUrl(group),
      validate: (body) => /^1 /m.test(body),
      invalid: 'no TLE lines in response',
    })),
    ...CORE_GROUPS.map((group) => ({
      fileName: `celestrak-satcat-${group}.json`,
      url: celestrakSatcatUrl(group),
      validate: (body) => /^OBJECT_NAME,/.test(body),
      invalid: 'no SATCAT header in response',
    })),
  ];
  let index = 0;
  let succeeded = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (index < jobs.length) {
      const job = jobs[index++];
      if (await bakeOne(job)) succeeded += 1;
    }
  });
  await Promise.all(workers);
  console.log(
    `[bake] ${succeeded}/${jobs.length} CelesTrak cache files baked.`,
  );
  if (succeeded === 0) {
    throw new Error('no CelesTrak cache files could be baked');
  }
}

if (isDirectInvocation(process.argv[1], MODULE_PATH)) {
  main().catch((error) => {
    console.error(`[bake] ${error.message}`);
    process.exitCode = 1;
  });
}
