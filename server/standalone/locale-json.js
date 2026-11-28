/**
 * Serve the translation catalogs as JSON in dev. The translator loads them
 * with a JSON-attributed import, and the Vite dev server answers such an
 * import with a JavaScript module, which the browser rejects for a JSON
 * module (strict MIME checking). The production build emits each catalog as
 * its own chunk (see build/localeChunks.js), so this only matters in dev —
 * but the site now defaults to Arabic, so without it dev would fail to load
 * its catalog on every boot (and the stub-boot gate fails on the console
 * errors). Only the catalogs under src/i18n/locales/ are served this way;
 * every other JSON import keeps Vite's default handling.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CATALOG_URL = /^\/src\/i18n\/locales\/([^/?]+\.json)(?:\?.*)?$/;

export function localeJsonPlugin() {
  const install = (server) => {
    server.middlewares.use((req, res, next) => {
      const match = CATALOG_URL.exec(req.url ?? '');
      if (!match) return next();
      try {
        const file = fileURLToPath(
          new URL(`../../src/i18n/locales/${match[1]}`, import.meta.url),
        );
        const body = readFileSync(file);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          'Content-Length': body.length,
        });
        res.end(body);
      } catch {
        next();
      }
    });
  };
  return {
    name: 'locale-json',
    configureServer: install,
  };
}
