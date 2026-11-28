import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';
import type { Connect, Plugin } from 'vite';
import { defineConfig, loadEnv } from 'vite';
import {
  DEV_ENV_PREFIX,
  dashboardApiGuard,
  devApiProxy,
  isIdentityRequest,
  missingDevKeyWarning,
} from './dev-api-proxy';
import { stripHtmlComments } from './src/lib/strip-html-comments';

// Read version from root package.json at build time
const rootPackageJson = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf-8'),
) as { version: string };
const APP_VERSION = rootPackageJson.version;

/**
 * Middleware to expose Tailscale identity headers as a JSON endpoint.
 * When the admin dashboard is served via Tailscale Serve, these headers
 * are injected automatically by the Tailscale proxy.
 */
function tailscaleIdentityMiddleware(): Connect.NextHandleFunction {
  return (req, res, next) => {
    if (isIdentityRequest(req.url)) {
      const login = req.headers['tailscale-user-login'] as string | undefined;
      const name = req.headers['tailscale-user-name'] as string | undefined;
      const profilePic = req.headers['tailscale-user-profile-pic'] as string | undefined;

      const identity = {
        login: login || null,
        name: name || null,
        profilePic: profilePic || null,
        isAuthenticated: Boolean(login),
      };

      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(identity));
      return;
    }
    next();
  };
}

/**
 * Vite plugin to add the Tailscale identity endpoint and the /api guard.
 * Works in both dev and preview servers. Identity first: it is answered
 * locally and never proxied.
 */
function dashboardServerPlugin(): Plugin {
  return {
    name: 'dashboard-server',
    configureServer(server) {
      server.middlewares.use(tailscaleIdentityMiddleware());
      server.middlewares.use(dashboardApiGuard());
    },
    configurePreviewServer(server) {
      server.middlewares.use(tailscaleIdentityMiddleware());
      server.middlewares.use(dashboardApiGuard());
    },
  };
}

/**
 * pdf.js's static data and worker for the PDF preview image (v1.49.0;
 * `src/lib/preview-image-pdf.ts`), emitted under fixed names in a directory
 * named for the pdf.js version and a hash of its files, because pdf.js
 * builds each data file's address from a base URL and a fixed file name:
 *
 * - `pdf.worker.min.js`: the worker script, copied from pdfjs-dist's
 *   `build/pdf.worker.min.mjs` under a `.js` name: a Vite `?url` import keeps
 *   `.mjs`, and nginx's stock MIME table serves `.mjs` as
 *   `application/octet-stream`, which a browser refuses to run as a module
 *   worker; `.js` is `application/javascript`;
 * - `cmaps/`: pdf.js's packed character maps and their licence, fetched by
 *   the pdf.js worker only when a PDF's text needs one (CJK encodings);
 * - `wasm/`: only the two JavaScript image decoders (JPEG 2000; JBIG2 and
 *   CCITT) that pdf.js imports when WebAssembly is off, never a `.wasm` file:
 *   the dashboard policy has no `'wasm-unsafe-eval'`;
 * - the licence files that go with them.
 *
 * No font files: PDFs that name a standard font are drawn with system fonts
 * (see `preview-image-pdf.ts`). Every file is on-demand: nothing at start-up
 * loads it (`scripts/check-dashboard-gzip.mjs`). The dev server serves the
 * same files at the same addresses.
 */
const PDFJS_WASM_FILES = [
  'openjpeg_nowasm_fallback.js',
  'jbig2_nowasm_fallback.js',
  'LICENSE_OPENJPEG',
  'LICENSE_PDFJS_OPENJPEG',
  'LICENSE_JBIG2',
  'LICENSE_PDFJS_JBIG2',
] as const;

/**
 * The hash in the data directory's name: the first 12 hex digits of a
 * SHA-256 over every served file, in name order, each as its name, a NUL, its
 * bytes and a NUL. nginx marks `/assets/` immutable for a year and these
 * files keep fixed names, so any changed byte must move the address.
 * `scripts/check-dashboard-gzip.mjs` (`pdfjsDataHash`) computes the same over
 * the built directory and fails the gate when the name disagrees.
 */
function pdfjsDataHash(files: ReadonlyMap<string, Buffer>): string {
  const hash = createHash('sha256');
  for (const name of [...files.keys()].toSorted()) {
    hash.update(name);
    hash.update('\0');
    hash.update(files.get(name) ?? Buffer.alloc(0));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

function pdfjsStaticData(): { plugin: Plugin; dataPath: string } {
  const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    version: string;
  };
  // Served name (under `base`) -> file in pdfjs-dist: only these, so no
  // other path in the package can be reached through the dev server
  const files = new Map<string, string>([
    ['pdf.worker.min.js', 'build/pdf.worker.min.mjs'],
    ...readdirSync(path.join(root, 'cmaps')).map((name): [string, string] => [
      `cmaps/${name}`,
      `cmaps/${name}`,
    ]),
    ...PDFJS_WASM_FILES.map((name): [string, string] => [`wasm/${name}`, `wasm/${name}`]),
    ['LICENSE', 'LICENSE'],
  ]);
  const contents = new Map(
    [...files].map(([to, from]): [string, Buffer] => [to, readFileSync(path.join(root, from))]),
  );
  const base = `assets/pdfjs-${version}-${pdfjsDataHash(contents)}`;
  const plugin: Plugin = {
    name: 'pdfjs-static-data',
    // `vite dev` serves the same files at the same addresses as the build
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0] ?? '';
        const name = pathname.startsWith(`/${base}/`) ? pathname.slice(base.length + 2) : '';
        const body = contents.get(name);
        if (!body) {
          next();
          return;
        }
        res.setHeader(
          'Content-Type',
          name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream',
        );
        res.end(body);
      });
    },
    generateBundle() {
      for (const [name, source] of contents) {
        this.emitFile({ type: 'asset', fileName: `${base}/${name}`, source });
      }
    },
  };
  return { plugin, dataPath: `/${base}/` };
}

// https://vite.dev/config/
export default defineConfig(({ mode, command }) => {
  // One proxy config for the dev and preview servers, from admin/.env.local
  // (DASHBOARD_DEV_*; see dev-api-proxy.ts)
  const devEnv = loadEnv(mode, import.meta.dirname, DEV_ENV_PREFIX);
  const warning = command === 'serve' ? missingDevKeyWarning(devEnv) : null;
  if (warning) console.warn(warning);
  const proxy = devApiProxy(devEnv);
  const pdfjs = pdfjsStaticData();
  return {
    plugins: [react(), tailwindcss(), dashboardServerPlugin(), stripHtmlComments(), pdfjs.plugin],
    define: {
      // Inject version at build time from root package.json
      __APP_VERSION__: JSON.stringify(APP_VERSION),
      // The pdf.js data directory, named with its files' hash (v1.49.0)
      BIFROST_PDFJS_DATA_PATH: JSON.stringify(pdfjs.dataPath),
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, './src'),
      },
    },
    build: {
      // The size check reads which files load at start-up from the manifest
      // (`scripts/check-dashboard-gzip.mjs`, v1.49.0). Both Dockerfiles
      // delete `dist/.vite/` after the build, so nginx never serves it
      manifest: true,
    },
    // No CORS on either server (v1.39.0): the dashboard calls its own origin,
    // so no other origin has a reason to read it, and Vite's default allows
    // any localhost origin
    server: {
      port: 3001,
      proxy,
      cors: false,
    },
    preview: {
      port: 3001,
      proxy,
      cors: false,
    },
  };
});
