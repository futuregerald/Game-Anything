import { createHash } from 'node:crypto';
import { cp, link, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageJSON, playableIdentity } from './blind.mjs';
import { gamePlatforms, localeConfig, shippedLocale } from './presentation.mjs';
import { previewRuntime, runtimeDigest } from './preview-runtime.mjs';
import { BROWSER_READY_MS, gameEntryURL, serve, UsageError } from '../../core/runtime.mjs';

const firstPort = 22000;
const portCount = 10000;

// Local previews keep a stable origin. Verification can still open ephemeral servers.
export async function bindPreviewOrigin(source, listen, { scope, env = process.env } = {}) {
  const stateHome = env.XDG_STATE_HOME;
  const state = path.isAbsolute(stateHome || '') ? stateHome : path.join(homedir(), '.local', 'state');
  const directory = path.join(state, 'game-anything', 'preview-origins');
  const identity = createHash('sha256').update(scope ? scope + '\0' : '').update(await realpath(source)).digest('hex');
  const address = path.join(directory, identity);

  const assignedPort = async () => {
    const stored = await readFile(address, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (stored === null) return null;
    const port = Number(stored);
    if (!Number.isInteger(port) || port < firstPort || port >= firstPort + portCount) {
      throw new UsageError(`Invalid saved preview port in ${address}`);
    }
    return port;
  };
  const bind = (port) => listen(port).catch((error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    throw new UsageError(`Saved preview port ${port} is in use. Close the process using it before restarting this preview.`);
  });

  await mkdir(directory, { recursive: true, mode: 0o700 });
  const existing = await assignedPort();
  if (existing !== null) return bind(existing);

  const offset = Number.parseInt(identity.slice(0, 8), 16) % portCount;
  for (let i = 0; i < portCount; i++) {
    const port = firstPort + (offset + i) % portCount;
    const claim = path.join(directory, String(port));
    try {
      await mkdir(claim, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      continue;
    }

    let server;
    let assigned = false;
    try {
      server = await listen(port);
      const reservation = path.join(claim, 'port');
      await writeFile(reservation, String(port), { mode: 0o600 });
      // Publish only a complete reservation. A simultaneous start can publish the same
      // game's address first, in which case this process releases its unused port.
      await link(reservation, address);
      assigned = true;
      return server;
    } catch (error) {
      if (server && error.code === 'EEXIST') break;
      if (server || error.code !== 'EADDRINUSE') throw error;
    } finally {
      if (!assigned) {
        await server?.close();
        await rm(claim, { recursive: true, force: true });
      }
    }
  }

  const concurrent = await assignedPort();
  if (concurrent !== null) return bind(concurrent);
  throw new UsageError('No free loopback port for a persistent game preview');
}

const reviewSegment = '_ga-review';
export const reviewPath = `/${reviewSegment}/`;
const reviewHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const playHeaders = {
  ...reviewHeaders,
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; "
    + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; "
    + "media-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; "
    + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export function playableScope(entry) {
  const scope = entry.split('/')[0];
  if (['production', 'design', 'qa', 'agents', 'store', 'offline', 'node_modules', reviewSegment].includes(scope) || scope.startsWith('.')) {
    throw new UsageError('playable preview needs a separate playable directory');
  }
  return scope;
}

export async function freezePlayable({ root, scope, manifest, buildDigest }, snapshot) {
  await mkdir(snapshot);
  if (!scope) return;
  await cp(path.join(root, scope), path.join(snapshot, scope), { recursive: true, preserveTimestamps: true });
  if (playableIdentity(snapshot, manifest).digest !== buildDigest ||
      runtimeDigest(await packageJSON(root, 'ga.json')) !== runtimeDigest(manifest)) {
    throw new UsageError('playable build or runtime changed during preview preparation');
  }
  await writeFile(path.join(snapshot, 'ga.json'), JSON.stringify(previewRuntime(manifest)));
}

export function serveScopedPreview(snapshot, { scope, reviewDir, source, runners } = {}) {
  const listen = (port) => serve(snapshot, { port, scope, publicFiles: ['ga.json'], responseHeaders: playHeaders, runners,
    review: reviewDir && { segment: reviewSegment, root: reviewDir, headers: reviewHeaders } });
  return source ? bindPreviewOrigin(source, listen) : listen(0);
}

function privateOrigin(value) {
  const invalid = () => new UsageError('private preview adapter must return a non-loopback HTTPS origin');
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      /^(?:localhost\.?|.*\.localhost\.?|127\.|0\.0\.0\.0$|\[.*\]$)/iu.test(url.hostname)) {
    throw invalid();
  }
  return url.origin;
}

export async function previewRoute(server, { device, separateDevice = device !== 'desktop', ...details }) {
  const route = { kind: 'local', reachability: 'same-host-only', device, separateDevice };
  const local = { origin: server.base, route };
  const adapterFile = process.env.GA_CHECKPOINT_PREVIEW_ADAPTER;
  if (!adapterFile) return local;
  if (!path.isAbsolute(adapterFile)) throw new UsageError('GA_CHECKPOINT_PREVIEW_ADAPTER must be an absolute path to a host module');
  const host = await import(pathToFileURL(adapterFile).href);
  const adapter = await host.openPreview({ origin: server.base, device, ...details });
  if (!adapter) return local;
  try {
    const origin = privateOrigin(adapter.origin);
    if (typeof adapter.id !== 'string' || !adapter.id.trim()) throw new UsageError('private preview adapter must identify the route');
    return { origin, close: adapter.close?.bind(adapter),
      route: { ...route, kind: 'private', id: adapter.id, reachability: 'target-device-pending' } };
  } catch (error) {
    await adapter.close?.();
    throw error;
  }
}

export function describePreview(route, lang) {
  if (route.kind === 'local') return lang === 'zh-CN'
    ? '本设备。无法在其他设备上预览。'
    : 'This device. Separate-device preview unavailable.';
  return lang === 'zh-CN'
    ? '制作者已打开私有预览。目标设备能否访问仍需在该设备上确认。'
    : 'The private preview opened from this host. Reachability from the requested device is pending confirmation.';
}

export function previewOutput({ server, origin, route, pathname, locale, buildDigest }) {
  return { url: origin + pathname, access: route.kind === 'local' ? 'this-device' : 'private',
    locale: locale ?? null, buildDigest: buildDigest ?? null, localUrl: server.base + pathname,
    separateDevice: route.kind === 'local' ? 'unavailable' : 'pending-confirmation' };
}

export async function openPlayablePreview(root, { source, buildDigest, runtimeDigest: expectedRuntime, lang, device, stage = 'serve' } = {}) {
  root = await realpath(root);
  const manifest = await packageJSON(root, 'ga.json');
  const build = playableIdentity(root, manifest);
  const scope = playableScope(build.entry);
  if ((buildDigest && build.digest !== buildDigest) || (expectedRuntime && runtimeDigest(manifest) !== expectedRuntime)) {
    throw new UsageError('playable build or runtime changed; run verification again');
  }

  const temp = await mkdtemp(path.join(tmpdir(), 'ga-preview-'));
  const snapshot = path.join(temp, 'play');
  let server, forwarding;
  const close = async () => {
    try { await forwarding?.close?.(); }
    finally {
      try { await server?.close(); }
      finally { await rm(temp, { recursive: true, force: true }); }
    }
  };
  try {
    await freezePlayable({ root, scope, manifest, buildDigest: build.digest }, snapshot);
    const languages = localeConfig(snapshot, manifest);
    const locale = shippedLocale(languages, lang ?? languages.default);
    if (lang && !locale) throw new UsageError(`preview locale ${lang} is not shipped`);
    const playPath = gameEntryURL('', build.entry, { lang: lang && locale });
    server = await serveScopedPreview(snapshot, { scope, source, runners: manifest.runners });
    forwarding = await previewRoute(server, { stage, device: device ?? gamePlatforms(manifest)[0],
      revision: build.digest, playPath });
    if (forwarding.route.kind === 'private') {
      const load = async (pathname) => {
        const response = await fetch(forwarding.origin + pathname, {
          redirect: 'error', signal: AbortSignal.timeout(BROWSER_READY_MS),
        }).catch((error) => {
          throw new UsageError(`separate-device preview unavailable at ${pathname}: ${error.cause?.message ?? error.message}`);
        });
        if (!response.ok) throw new UsageError(`private preview did not open ${pathname} (HTTP ${response.status})`);
        return Buffer.from(await response.arrayBuffer());
      };
      const [entry, runtime] = await Promise.all([load(playPath), load('/ga.json')]);
      if (!entry.equals(await readFile(path.join(snapshot, build.entry))) ||
          !runtime.equals(await readFile(path.join(snapshot, 'ga.json')))) {
        throw new UsageError('private preview served a different play entry or runtime declaration');
      }
    }
    return { ...previewOutput({ server, ...forwarding, pathname: playPath, locale, buildDigest: build.digest }),
      reachability: describePreview(forwarding.route, locale), close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

export function serveRawPreview(root) {
  return bindPreviewOrigin(root, (port) => serve(root, { port }), { scope: 'raw' });
}

export async function waitForPreviewStop(close) {
  let stop;
  try {
    await new Promise((resolve) => {
      stop = resolve;
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await close();
  }
}
