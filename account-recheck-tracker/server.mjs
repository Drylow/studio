import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const ROOT = resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const PUBLIC = join(ROOT, 'public');
const DATA = process.env.DATA_DIR || '/data';
const ACCOUNTS_FILE = join(DATA, 'accounts.json');
const STATE_FILE = join(DATA, 'state.json');
const ACCESS_KEY = process.env.ACCESS_KEY || '';
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

if (!ACCESS_KEY) throw new Error('ACCESS_KEY is required');

const sessionValue = createHash('sha256').update(`recheck-session:${ACCESS_KEY}`).digest('hex');
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const accounts = JSON.parse(await readFile(ACCOUNTS_FILE, 'utf8'));
let state = { statuses: {}, updatedAt: null };
try {
  const loaded = JSON.parse(await readFile(STATE_FILE, 'utf8'));
  if (loaded && typeof loaded.statuses === 'object') state = loaded;
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

let writeChain = Promise.resolve();
function persist() {
  writeChain = writeChain.then(async () => {
    await mkdir(DATA, { recursive: true });
    const temporary = `${STATE_FILE}.${randomBytes(5).toString('hex')}.tmp`;
    await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(temporary, STATE_FILE);
  });
  return writeChain;
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(part => part.trim()).filter(Boolean).map(part => {
    const index = part.indexOf('=');
    return index < 0 ? [part, ''] : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
  }));
}

function authenticated(req) {
  return safeEqual(cookies(req).recheck_session || '', sessionValue);
}

function json(res, statusCode, value, extra = {}) {
  const body = JSON.stringify(value);
  res.writeHead(statusCode, { ...securityHeaders, ...extra, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req, limit = 16_384) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('body_too_large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function serveStatic(pathname, res) {
  let requested = decodeURIComponent(pathname);
  if (requested === '/' || requested.endsWith('/')) requested += 'index.html';
  const file = normalize(join(PUBLIC, requested));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403, securityHeaders);
    return res.end('Forbidden');
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw Object.assign(new Error('not_found'), { code: 'ENOENT' });
    res.writeHead(200, { ...securityHeaders, 'Content-Type': types[extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(res);
  } catch (error) {
    res.writeHead(error.code === 'ENOENT' ? 404 : 500, securityHeaders);
    res.end(error.code === 'ENOENT' ? 'Not found' : 'Error');
  }
}

function exportText(status) {
  const selected = accounts.filter(account => (state.statuses[account.id]?.status || 'unreviewed') === status);
  const blocks = selected.map(account => {
    const lines = [
      `Account ID: ${account.id}`,
      `Destination: ${account.group}`,
      `Tier: ${account.tier}`,
      `Impressions: ${account.impressions}`,
      `Email: ${account.email}`,
      `Password: ${account.password}`,
    ];
    if (account.recovery) lines.push(`Recovery email: ${account.recovery}`);
    if (account.recoveryPassword) lines.push(`Recovery password: ${account.recoveryPassword}`);
    if (account.recoveryUrl) lines.push(`Recovery site: ${account.recoveryUrl}`);
    if (account.totp) {
      lines.push(`2FA secret: ${account.totp}`);
      lines.push(`2FA link: https://api2fa.com/#${String(account.totp).replace(/\s+/g, '')}`);
    }
    if (account.appPassword) lines.push(`App password: ${account.appPassword}`);
    if (account.proxy) lines.push(`Proxy: ${account.proxy}`);
    return lines.join('\r\n');
  });
  return blocks.join('\r\n\r\n------------------------------\r\n\r\n') + (blocks.length ? '\r\n' : '');
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local');
    const pathname = url.pathname;

    if (pathname === '/health') return json(res, 200, { ok: true, accounts: accounts.length });

    if (pathname === '/api/login' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req) || '{}'); } catch { return json(res, 400, { error: 'Invalid request.' }); }
      if (!safeEqual(body.key || '', ACCESS_KEY)) return json(res, 401, { error: 'Wrong access key.' });
      return json(res, 200, { ok: true }, { 'Set-Cookie': `recheck_session=${sessionValue}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800` });
    }

    if (pathname === '/api/logout' && req.method === 'POST') {
      return json(res, 200, { ok: true }, { 'Set-Cookie': 'recheck_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
    }

    if (pathname === '/api/session') return json(res, authenticated(req) ? 200 : 401, { authenticated: authenticated(req) });

    if (pathname.startsWith('/api/') && !authenticated(req)) return json(res, 401, { error: 'Sign in required.' });

    if (pathname === '/api/accounts' && req.method === 'GET') {
      return json(res, 200, { accounts, statuses: state.statuses, updatedAt: state.updatedAt });
    }

    if (pathname === '/api/status' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req) || '{}'); } catch { return json(res, 400, { error: 'Invalid request.' }); }
      const id = String(body.id || '');
      const status = String(body.status || 'unreviewed');
      const note = String(body.note || '').slice(0, 240);
      if (!accounts.some(account => account.id === id)) return json(res, 404, { error: 'Account not found.' });
      if (!['unreviewed', 'pending', 'checked', 'unused'].includes(status)) return json(res, 400, { error: 'Invalid status.' });
      if (status === 'unreviewed' && !note) delete state.statuses[id];
      else state.statuses[id] = { status, note, at: new Date().toISOString() };
      state.updatedAt = new Date().toISOString();
      await persist();
      return json(res, 200, { ok: true, entry: state.statuses[id] || null, updatedAt: state.updatedAt });
    }

    if (pathname === '/api/export' && req.method === 'GET') {
      const status = String(url.searchParams.get('status') || 'unused');
      if (!['unreviewed', 'pending', 'checked', 'unused'].includes(status)) return json(res, 400, { error: 'Invalid status.' });
      const body = exportText(status);
      res.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="recheck-${status}.txt"`, 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
      return res.end(body);
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(pathname, res);
    res.writeHead(405, securityHeaders);
    res.end('Method not allowed');
  } catch (error) {
    if (!res.headersSent) json(res, error.status || 500, { error: error.status === 413 ? 'Request too large.' : 'Server error.' });
    else res.end();
    if (error.status !== 413) console.error(new Date().toISOString(), error);
  }
}).listen(PORT, HOST, () => console.log(`Recheck tracker listening on ${HOST}:${PORT}`));

