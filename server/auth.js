import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export const sha = (s) => createHash('sha256').update(s).digest('hex');
export const token = (n = 32) => randomBytes(n).toString('base64url');
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };

export function hashPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10 || pw.length > 200) fail(400, 'La contraseña debe tener al menos 10 caracteres');
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 32).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(String(pw), Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}
const DUMMY = `${'00'.repeat(16)}:${'00'.repeat(32)}`;

// Límite simple en memoria: alcanza porque la app corre en un único proceso.
export function limiter(max, windowMs) {
  const hits = new Map();
  const live = (k) => { const h = hits.get(k); return h && h.until > Date.now() ? h : null; };
  return {
    blocked: (k) => (live(k)?.n || 0) >= max,
    hit(k) {
      const h = live(k);
      if (h) h.n++; else {
        if (hits.size > 10000) for (const x of hits.keys()) if (!live(x)) hits.delete(x);
        hits.set(k, { n: 1, until: Date.now() + windowMs });
      }
    },
    clear: (k) => hits.delete(k),
  };
}

const COOKIE = 'crm_session';
const DAYS = 7;
const readCookie = (req) => (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === COOKIE)?.[1];

export function setupAuth(app, db) {
  const secure = (process.env.COOKIE_SECURE ?? String(process.env.NODE_ENV === 'production')) === 'true';
  const opts = { httpOnly: true, sameSite: 'strict', secure, path: '/' };
  const byAccount = limiter(8, 15 * 60e3), byIp = limiter(40, 15 * 60e3);

  app.post('/api/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const key = `${req.ip}|${email}`;
    if (byAccount.blocked(key) || byIp.blocked(req.ip)) fail(429, 'Demasiados intentos. Probá en 15 minutos');
    const u = db.get('SELECT * FROM users WHERE email=? AND active=1', email);
    const ok = checkPassword(req.body?.password ?? '', u?.password_hash || DUMMY);
    if (!u || !ok) { byAccount.hit(key); byIp.hit(req.ip); fail(401, 'Email o contraseña incorrectos'); }
    byAccount.clear(key);
    db.run('DELETE FROM sessions WHERE expires<?', Date.now());
    const t = token();
    db.insert('sessions', { token_hash: sha(t), user_id: u.id, expires: Date.now() + DAYS * 864e5 });
    res.cookie(COOKIE, t, { ...opts, maxAge: DAYS * 864e5 }).json({ ok: true });
  });

  app.use('/api', (req, _res, next) => {
    const t = readCookie(req);
    req.user = t && db.get('SELECT u.id,u.name,u.email,u.role,u.branch_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>? AND u.active=1', sha(t), Date.now());
    if (!req.user) fail(401, 'Iniciá sesión');
    next();
  });
  app.post('/api/logout', (req, res) => {
    db.run('DELETE FROM sessions WHERE token_hash=?', sha(readCookie(req)));
    res.clearCookie(COOKIE, opts).json({ ok: true });
  });
  app.get('/api/me', (req, res) => res.json(req.user));
  app.post('/api/password', (req, res) => {
    const u = db.get('SELECT password_hash FROM users WHERE id=?', req.user.id);
    if (!checkPassword(req.body?.current ?? '', u.password_hash)) fail(400, 'La contraseña actual no coincide');
    db.update('users', req.user.id, { password_hash: hashPassword(req.body.password) });
    db.run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', req.user.id, sha(readCookie(req)));
    res.json({ ok: true });
  });
}
