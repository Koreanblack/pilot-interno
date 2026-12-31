import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { now, today } from './db.js';
import { setupAuth, HttpError, fail, sha, token, limiter } from './auth.js';
import { R, LEAD_STATUS, can, getRow, listRows, saveRow, removeRow, audit, newSurvey } from './resources.js';
import { intake, logActivity, notifyBoss } from './leads.js';
import { sendWhatsApp, sendMail, waEnabled, mailEnabled, emit } from './messaging.js';
import { folder, folderPatch, ITEMS } from './folder.js';
import { parseStock, syncStock } from './stock.js';
import { report, dashboard } from './reports.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const allow = (u, ...roles) => roles.includes(u.role) || fail(403, 'No tenés permiso');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  // El apóstrofo evita que Excel ejecute texto cargado por terceros como fórmula.
  const cell = (v) => { let x = v == null ? '' : String(v); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(x)) x = `'${x}`; return /[",;\n\r]/.test(x) ? `"${x.replaceAll('"', '""')}"` : x; };
  return `\ufeff${[cols, ...rows.map((r) => cols.map((c) => r[c]))].map((l) => l.map(cell).join(';')).join('\r\n')}`;
}
const sendCsv = (res, name, rows) => res.type('text/csv').attachment(`${name}-${today()}.csv`).send(toCsv(rows));

export function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', Number(process.env.TRUST_PROXY) || 0);
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    next();
  });
  app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  const xlsx = express.raw({ type: ['application/octet-stream', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], limit: '10mb' });
  app.get('/health', (_req, res) => { db.get('SELECT 1'); res.json({ ok: true }); });

  // ---------- Integraciones ----------
  app.post('/integrations/leads', (req, res) => {
    const key = db.get('SELECT * FROM api_keys WHERE key_hash=? AND active=1 AND scope=?', sha(String(req.headers['x-api-key'] || '')), 'leads') || fail(401, 'API key inválida');
    const r = intake(db, { ...req.body, source: req.body?.source ?? key.source_id });
    res.status(r.duplicate ? 200 : 201).json(r);
  });
  // Actualización automática del stock: recibe el .xlsx tal como llega por mail.
  app.post('/integrations/stock', xlsx, async (req, res) => {
    db.get('SELECT 1 FROM api_keys WHERE key_hash=? AND active=1 AND scope=?', sha(String(req.headers['x-api-key'] || '')), 'stock') || fail(401, 'API key inválida');
    res.json(syncStock(db, await parseStock(req.body), { apply: true, filename: String(req.query.name || 'automático') }));
  });
  app.get('/integrations/whatsapp', (req, res) => {
    const v = process.env.WHATSAPP_VERIFY_TOKEN;
    if (!v || !safeEq(req.query['hub.verify_token'] || '', v)) fail(403, 'Token inválido');
    res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
  });
  app.post('/integrations/whatsapp', (req, res) => {
    const secret = process.env.WHATSAPP_APP_SECRET || fail(503, 'WhatsApp no configurado');
    if (!safeEq(req.headers['x-hub-signature-256'] || '', `sha256=${createHmac('sha256', secret).update(req.rawBody || '').digest('hex')}`)) fail(401, 'Firma inválida');
    for (const change of (req.body?.entry || []).flatMap((e) => e.changes || [])) {
      const v = change.value || {};
      for (const m of v.messages || []) {
        if (db.get('SELECT 1 FROM activities WHERE external_id=?', String(m.id))) continue;
        const body = m.text?.body || m.button?.text || `[${m.type}]`;
        const r = db.tx(() => {
          const lead = intake(db, { phone: m.from, name: v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name, source: 'WhatsApp' });
          logActivity(db, lead.id, null, 'whatsapp', body, { direction: 'entrante', external_id: String(m.id) });
          return lead;
        });
        const auto = db.setting('wa_autoreply');
        if (!r.duplicate && auto && waEnabled()) sendWhatsApp(m.from, auto)
          .then((id) => logActivity(db, r.id, null, 'whatsapp', auto, { direction: 'saliente', external_id: id }))
          .catch((e) => logActivity(db, r.id, null, 'sistema', `Falló la respuesta automática: ${e.message}`));
      }
    }
    res.json({ ok: true });
  });

  // ---------- Público: turnero, encuestas y catálogo ----------
  const pub = limiter(60, 60 * 60e3);
  const throttle = (req) => { if (pub.blocked(req.ip)) fail(429, 'Demasiados pedidos. Probá más tarde'); pub.hit(req.ip); };
  const survey = (t) => db.get('SELECT s.*,c.name contact FROM surveys s JOIN contacts c ON c.id=s.contact_id WHERE token=?', String(t)) || fail(404, 'Encuesta inexistente');
  app.get('/public/surveys/:token', (req, res) => { const s = survey(req.params.token); res.json({ kind: s.kind, name: s.contact.split(' ')[0], answered: !!s.answered_at }); });
  app.post('/public/surveys/:token', (req, res) => {
    throttle(req);
    const score = Number(req.body?.score);
    if (!Number.isInteger(score) || score < 0 || score > 10) fail(400, 'Elegí un puntaje de 0 a 10');
    db.tx(() => {
      const s = survey(req.params.token);
      if (s.answered_at) fail(409, 'La encuesta ya fue respondida');
      const comment = String(req.body.comment || '').trim().slice(0, 2000) || null;
      db.update('surveys', s.id, { score, comment, answered_at: now() });
      if (score <= 6 && s.sale_id) notifyBoss(db, db.get('SELECT l.id,l.branch_id FROM sales x JOIN leads l ON l.id=x.lead_id WHERE x.id=?', s.sale_id), `Encuesta con puntaje ${score}: contactar al cliente`);
    });
    res.json({ ok: true });
  });
  app.get('/public/stock.json', (_req, res) => res.set('Access-Control-Allow-Origin', '*').json(db.all(`SELECT t.id,t.condition,COALESCE(m.name,t.description) model,m.version,t.description,t.year,t.color,t.km,t.price,t.currency,b.name branch FROM vehicles t LEFT JOIN models m ON m.id=t.model_id LEFT JOIN branches b ON b.id=t.branch_id WHERE t.published=1 AND t.status='disponible' ORDER BY t.id DESC`)));
  app.get('/encuesta/:token', (_req, res) => res.sendFile('encuesta.html', { root: PUBLIC }));
  app.use(express.static(PUBLIC));

  // ---------- API autenticada ----------
  setupAuth(app, db);
  const api = express.Router();
  app.use('/api', api);

  api.get('/lookups', (req, res) => {
    const act = (t) => db.all(`SELECT * FROM ${t} ORDER BY name`);
    const u = req.user;
    const users = u.role === 'vendedor' ? [{ id: u.id, name: u.name, role: u.role, branch_id: u.branch_id, active: 1 }]
      : db.all(`SELECT id,name,role,branch_id,active FROM users WHERE ${u.role === 'supervisor' ? `branch_id=${Number(u.branch_id) || 0}` : '1=1'} ORDER BY name`);
    res.json({ branches: act('branches'), sources: act('sources'), loss_reasons: act('loss_reasons'), models: act('models'), templates: act('templates'), users, lead_status: LEAD_STATUS, whatsapp: waEnabled(), mail: mailEnabled(), last_stock: db.get('SELECT filename,created_at,total FROM stock_imports ORDER BY id DESC LIMIT 1') || null, company: db.setting('company') });
  });
  api.get('/dashboard', (req, res) => res.json(dashboard(db, req.user)));
  api.get('/reports', (req, res) => res.json(report(db, req.user, req.query)));
  api.get('/settings', (req, res) => { allow(req.user, 'admin'); res.json(Object.fromEntries(db.all('SELECT key,value FROM settings').map((x) => [x.key, x.value]))); });
  api.put('/settings', (req, res) => {
    allow(req.user, 'admin');
    const num = { sla_minutes: [1, 10080], max_discount_pct: [0, 100] };
    db.tx(() => {
      for (const [k, v] of Object.entries(req.body || {})) {
        if (db.setting(k) === undefined) fail(400, `Ajuste desconocido: ${k}`);
        if (num[k] && !(v !== '' && Number(v) >= num[k][0] && Number(v) <= num[k][1])) fail(400, `Valor inválido: ${k}`);
        db.run('UPDATE settings SET value=? WHERE key=?', String(v).slice(0, 1000), k);
      }
      audit(db, req.user, 'editar', 'settings', null, req.body);
    });
    res.json({ ok: true });
  });
  api.get('/api_keys', (req, res) => { allow(req.user, 'admin'); res.json({ rows: db.all('SELECT k.id,k.name,k.active,k.scope,k.created_at,s.name source FROM api_keys k LEFT JOIN sources s ON s.id=k.source_id ORDER BY k.id DESC') }); });
  api.post('/api_keys', (req, res) => {
    allow(req.user, 'admin');
    const name = String(req.body?.name || '').trim() || fail(400, 'Falta el nombre'), key = `gj_${token()}`;
    const src = Number(req.body.source_id) || null;
    if (src && !db.get('SELECT 1 FROM sources WHERE id=?', src)) fail(400, 'Origen inexistente');
    const id = db.insert('api_keys', { scope: req.body.scope === 'stock' ? 'stock' : 'leads', name, key_hash: sha(key), source_id: src, created_at: now() });
    audit(db, req.user, 'crear', 'api_keys', id);
    res.status(201).json({ id, key });
  });
  api.delete('/api_keys/:id', (req, res) => { allow(req.user, 'admin'); db.run('UPDATE api_keys SET active=0 WHERE id=?', Number(req.params.id)); audit(db, req.user, 'revocar', 'api_keys', Number(req.params.id)); res.json({ ok: true }); });
  api.get('/audit', (req, res) => { allow(req.user, 'admin'); res.json({ rows: db.all('SELECT a.*,u.name user FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 300') }); });

  // Leads
  api.post('/leads', (req, res) => {
    if (!can(req.user, 'leads', 'write')) fail(403, 'No tenés permiso');
    const r = intake(db, req.body || {}, { user: req.user, manual: true });
    audit(db, req.user, 'crear', 'leads', r.id);
    res.status(201).json(r);
  });
  api.post('/leads/import', (req, res) => {
    allow(req.user, 'admin', 'gerente', 'supervisor');
    const rows = req.body?.rows;
    if (!Array.isArray(rows) || !rows.length || rows.length > 2000) fail(400, 'El archivo debe tener entre 1 y 2000 filas');
    const out = { created: 0, duplicates: 0, errors: [] };
    rows.forEach((r, i) => {
      try { intake(db, { source: 'Importación', ...r }, { user: req.user, rules: false }).duplicate ? out.duplicates++ : out.created++; }
      catch (e) { if (!(e instanceof HttpError)) throw e; out.errors.push({ row: i + 2, error: e.message }); }
    });
    audit(db, req.user, 'importar', 'leads', null, { created: out.created, duplicates: out.duplicates, errors: out.errors.length });
    res.json(out);
  });
  api.get('/leads/:id/full', (req, res) => {
    const u = req.user, lead = getRow(db, u, 'leads', req.params.id), sub = (t) => listRows(db, u, t, { lead_id: lead.id }).rows;
    res.json({ lead, favorite: !!db.get('SELECT 1 FROM favorites WHERE lead_id=? AND user_id=?', lead.id, u.id), documents: db.all('SELECT d.id,d.name,d.size,d.created_at,u.name user FROM documents d LEFT JOIN users u ON u.id=d.user_id WHERE lead_id=? ORDER BY d.id DESC', lead.id),
      contact: getRow(db, u, 'contacts', lead.contact_id), activities: db.all('SELECT a.*,u.name user FROM activities a LEFT JOIN users u ON u.id=a.user_id WHERE lead_id=? ORDER BY a.id DESC', lead.id),
      tasks: sub('tasks'), quotes: sub('quotes'), appraisals: sub('appraisals'), sale: db.get(`SELECT id FROM sales WHERE lead_id=? AND status<>'anulada'`, lead.id) || null });
  });
  api.post('/leads/:id/activities', async (req, res) => {
    const u = req.user, lead = getRow(db, u, 'leads', req.params.id), { kind, send } = req.body || {};
    const body = String(req.body?.body || '').trim().slice(0, 4000) || fail(400, 'Escribí el detalle');
    if (!['nota', 'llamada', 'whatsapp', 'email', 'visita'].includes(kind)) fail(400, 'Tipo inválido');
    let external_id = null;
    if (kind === 'whatsapp' && send) { if (!waEnabled()) fail(400, 'WhatsApp API no está configurado'); external_id = await sendWhatsApp(lead.phone, body); }
    if (kind === 'email' && send) external_id = await sendMail(lead.email || fail(400, 'El cliente no tiene email'), String(req.body.subject || db.setting('company')).slice(0, 200), body);
    db.tx(() => {
      logActivity(db, lead.id, u.id, kind, body, { direction: kind === 'nota' ? null : 'saliente', external_id });
      const patch = { updated_at: now() };
      if (kind !== 'nota') { if (!lead.first_contact_at) patch.first_contact_at = now(); if (lead.status === 'nuevo') patch.status = 'contactado';
        db.run(`UPDATE tasks SET done_at=?,outcome=? WHERE lead_id=? AND done_at IS NULL AND title='Primer contacto'`, now(), kind, lead.id); }
      db.update('leads', lead.id, patch);
    });
    res.status(201).json({ ok: true });
  });

  api.post('/leads/:id/qualify', (req, res) => {
    const l = getRow(db, req.user, 'leads', req.params.id), { quality } = req.body || {};
    if (!['buena', 'mala'].includes(quality)) fail(400, 'Elegí buen lead o mal lead');
    if (l.quality) fail(400, 'El lead ya fue calificado');
    if (['ganado', 'perdido'].includes(l.status)) fail(400, 'El lead está cerrado');
    db.tx(() => {
      if (quality === 'mala') saveRow(db, req.user, 'leads', l.id, { status: 'perdido', loss_reason_id: req.body.loss_reason_id });
      else if (['nuevo', 'contactado'].includes(l.status)) saveRow(db, req.user, 'leads', l.id, { status: 'calificado' });
      db.update('leads', l.id, { quality, qualified_at: now() });
      logActivity(db, l.id, req.user.id, 'sistema', quality === 'buena' ? 'Calificado como buen lead' : 'Calificado como mal lead');
    });
    emit(db, quality === 'buena' ? 'buen_lead' : 'mal_lead', l.id);
    res.json({ ok: true });
  });
  api.put('/leads/:id/needs', (req, res) => {
    const l = getRow(db, req.user, 'leads', req.params.id), keys = ['usage', 'current_vehicle', 'budget', 'payment', 'term', 'charging', 'priorities', 'decision_maker'];
    db.update('leads', l.id, { needs: JSON.stringify(Object.fromEntries(keys.map((k) => [k, String(req.body?.[k] ?? '').trim().slice(0, 1000)]))), updated_at: now() });
    audit(db, req.user, 'editar', 'necesidades', l.id);
    res.json({ ok: true });
  });
  api.put('/leads/:id/favorite', (req, res) => {
    const l = getRow(db, req.user, 'leads', req.params.id);
    if (req.body?.on) db.run('INSERT OR IGNORE INTO favorites(user_id,lead_id) VALUES (?,?)', req.user.id, l.id); else db.run('DELETE FROM favorites WHERE user_id=? AND lead_id=?', req.user.id, l.id);
    res.json({ ok: true });
  });
  api.post('/leads/:id/assist', (req, res) => {
    const l = getRow(db, req.user, 'leads', req.params.id), why = String(req.body?.body || '').trim().slice(0, 300) || fail(400, 'Contá qué necesitás');
    const boss = db.tx(() => {
      const boss = notifyBoss(db, l, `Asistencia para ${req.user.name}: ${why}`, req.user.id) || fail(400, 'No hay supervisor ni gerente activo');
      logActivity(db, l.id, req.user.id, 'sistema', `Pidió asistencia a ${boss.name}: ${why}`);
      return boss;
    });
    res.status(201).json({ to: boss.name });
  });
  // Documentos: se guardan en la base para que el backup los incluya. El tipo se valida por contenido.
  const sniff = (b) => (b.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : b.subarray(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n' ? 'image/png' : null);
  const rawFile = express.raw({ type: 'application/octet-stream', limit: '10mb' });
  const fileOf = (req) => {
    const name = String(req.query.name || '').replace(/[\x00-\x1f/\\]/g, '').slice(0, 150) || fail(400, 'Falta el nombre');
    const mime = (Buffer.isBuffer(req.body) && sniff(req.body)) || fail(400, 'Solo se aceptan PDF, JPG o PNG');
    return { name, mime, size: req.body.length, data: req.body };
  };
  api.post('/leads/:id/documents', rawFile, (req, res) => {
    const l = getRow(db, req.user, 'leads', req.params.id), file = fileOf(req), { name } = file;
    const id = db.insert('documents', { lead_id: l.id, ...file, user_id: req.user.id, created_at: now() });
    logActivity(db, l.id, req.user.id, 'sistema', `Documento adjuntado: ${name}`); audit(db, req.user, 'crear', 'documents', id, { lead_id: l.id, name });
    res.status(201).json({ id });
  });
  const docFor = (req) => { const l = getRow(db, req.user, 'leads', req.params.id); return db.get('SELECT * FROM documents WHERE id=? AND lead_id=?', Number(req.params.doc) || 0, l.id) || fail(404, 'No encontrado'); };
  api.get('/leads/:id/documents/:doc', (req, res) => { const d = docFor(req); audit(db, req.user, 'descargar', 'documents', d.id); res.type(d.mime).attachment(d.name).send(Buffer.from(d.data)); });
  api.delete('/leads/:id/documents/:doc', (req, res) => { allow(req.user, 'admin', 'gerente', 'supervisor'); const d = docFor(req); db.run('DELETE FROM documents WHERE id=?', d.id); audit(db, req.user, 'borrar', 'documents', d.id, { lead_id: d.lead_id, name: d.name }); res.json({ ok: true }); });

  // Planilla diaria: primero muestra los cambios, después se aplican.
  api.post('/stock/import', rawFile, async (req, res) => {
    allow(req.user, 'admin', 'gerente', 'administracion');
    const apply = req.query.apply === '1', out = syncStock(db, await parseStock(req.body), { apply, confirm: req.query.confirm === '1', user: req.user, filename: String(req.query.name || '') });
    if (apply) audit(db, req.user, 'importar', 'vehicles', null, { created: out.created, updated: out.updated, removed: out.removed });
    res.json(out);
  });

  // Usado tasado -> stock
  api.post('/appraisals/:id/stock', (req, res) => {
    allow(req.user, 'admin', 'gerente');
    const id = db.tx(() => {
      const a = getRow(db, req.user, 'appraisals', req.params.id);
      if (!['tasado', 'tomado'].includes(a.status)) fail(400, 'El usado debe estar tasado y sin ingresar');
      const l = db.get('SELECT branch_id FROM leads WHERE id=?', a.lead_id);
      const vid = db.insert('vehicles', { condition: 'usado', description: a.description, year: a.year, plate: a.plate, km: a.km ?? 0, branch_id: l.branch_id, cost: a.offered_price, price: 0, currency: a.currency, arrived_at: today(), created_at: now() });
      db.update('appraisals', a.id, { status: 'ingresado', vehicle_id: vid });
      audit(db, req.user, 'ingresar a stock', 'appraisals', a.id, { vehicle_id: vid });
      return vid;
    });
    res.status(201).json({ id });
  });

  // Ventas
  api.post('/sales', (req, res) => {
    const u = req.user;
    const id = db.tx(() => {
      const q = getRow(db, u, 'quotes', req.body?.quote_id), l = db.get('SELECT * FROM leads WHERE id=?', q.lead_id);
      if (['ganado', 'perdido'].includes(l.status)) fail(400, 'El lead está cerrado');
      if (q.valid_until < today()) fail(400, 'El presupuesto está vencido');
      const v = db.get('SELECT * FROM vehicles WHERE id=?', Number(req.body.vehicle_id || q.vehicle_id) || 0) || fail(400, 'Elegí la unidad');
      if (!['disponible', 'en_transito'].includes(v.status)) fail(409, 'La unidad ya no está disponible');
      if (q.vehicle_id ? q.vehicle_id !== v.id : q.model_id !== v.model_id || v.condition === 'usado') fail(400, 'La unidad no corresponde al presupuesto');
      if (q.appraisal_id && db.get('SELECT status FROM appraisals WHERE id=?', q.appraisal_id).status !== 'tasado') fail(400, 'La tasación del usado cambió; rehacé el presupuesto');
      const sid = db.insert('sales', { lead_id: l.id, contact_id: l.contact_id, user_id: l.user_id, branch_id: l.branch_id, vehicle_id: v.id, quote_id: q.id, currency: q.currency, price: q.price, trade_in: q.trade_in, created_at: now() });
      db.insert('sale_folders', { sale_id: sid, sale_type: q.installments ? 'financiado' : ['plan', 'flota'].includes(l.business_type) ? l.business_type : 'contado' });
      [...(q.installments ? ['Aprobación de crédito'] : []), ...(q.appraisal_id ? ['Recepción del usado'] : []), 'Facturación', 'Patentamiento', 'Preparación de unidad', ...(q.extras ? ['Accesorios'] : [])]
        .forEach((name, position) => db.insert('sale_steps', { sale_id: sid, name, position }));
      db.update('vehicles', v.id, { status: 'reservado' });
      if (q.appraisal_id) db.update('appraisals', q.appraisal_id, { status: 'tomado' });
      db.update('leads', l.id, { status: 'ganado', closed_at: now(), updated_at: now() });
      db.run(`UPDATE tasks SET done_at=?,outcome='Venta registrada' WHERE lead_id=? AND done_at IS NULL`, now(), l.id);
      logActivity(db, l.id, u.id, 'sistema', `Venta #${sid} registrada`);
      emit(db, 'venta', l.id);
      audit(db, u, 'crear', 'sales', sid, { quote_id: q.id, vehicle_id: v.id });
      return sid;
    });
    res.status(201).json({ id });
  });
  const saleFor = (req, active = true) => {
    allow(req.user, 'admin', 'gerente', 'administracion');
    const s = getRow(db, req.user, 'sales', req.params.id);
    if (active && s.status !== 'activa') fail(400, 'La venta está cerrada');
    return s;
  };
  api.get('/sales/:id/full', (req, res) => {
    const sale = getRow(db, req.user, 'sales', req.params.id);
    res.json({ sale, folder: folder(db, sale.id), steps: db.all('SELECT s.*,u.name user FROM sale_steps s LEFT JOIN users u ON u.id=s.done_by WHERE sale_id=? ORDER BY position', sale.id),
      payments: db.all('SELECT p.*,u.name user FROM payments p LEFT JOIN users u ON u.id=p.user_id WHERE sale_id=? ORDER BY p.id', sale.id), survey: db.get('SELECT token,score FROM surveys WHERE sale_id=?', sale.id) || null });
  });

  // Carpeta comercial: la arma el vendedor, la aprueba o devuelve Administración.
  const openFolder = (req) => {
    const s = getRow(db, req.user, 'sales', req.params.id), f = folder(db, s.id);
    if (s.status !== 'activa' || !f) fail(400, 'La venta está cerrada');
    if (!['borrador', 'devuelta'].includes(f.status)) fail(400, 'La carpeta ya fue presentada');
    return { s, f };
  };
  const setFolder = (id, row) => { const k = Object.keys(row); if (k.length) db.run(`UPDATE sale_folders SET ${k.map((x) => `${x}=?`)} WHERE sale_id=?`, ...k.map((x) => row[x]), id); };
  api.patch('/sales/:id/folder', (req, res) => { const { s } = openFolder(req), row = folderPatch(req.body || {}); setFolder(s.id, row); audit(db, req.user, 'editar', 'carpeta', s.id, row); res.json(folder(db, s.id)); });
  api.post('/sales/:id/folder/docs/:item', rawFile, (req, res) => {
    const { s } = openFolder(req), item = ITEMS.find((i) => i.key === req.params.item && i.doc) || fail(404, 'No encontrado'), d = fileOf(req);
    const id = db.insert('folder_docs', { sale_id: s.id, item: item.key, ...d, user_id: req.user.id, created_at: now() });
    audit(db, req.user, 'crear', 'folder_docs', id, { sale_id: s.id, item: item.key, name: d.name });
    res.status(201).json({ id });
  });
  const folderDoc = (req, s) => db.get('SELECT * FROM folder_docs WHERE id=? AND sale_id=?', Number(req.params.doc) || 0, s.id) || fail(404, 'No encontrado');
  api.get('/sales/:id/folder/docs/:doc', (req, res) => { const d = folderDoc(req, getRow(db, req.user, 'sales', req.params.id)); audit(db, req.user, 'descargar', 'folder_docs', d.id); res.type(d.mime).attachment(d.name).send(Buffer.from(d.data)); });
  api.delete('/sales/:id/folder/docs/:doc', (req, res) => { const { s } = openFolder(req), d = folderDoc(req, s); db.run('DELETE FROM folder_docs WHERE id=?', d.id); audit(db, req.user, 'borrar', 'folder_docs', d.id, { sale_id: s.id, name: d.name }); res.json({ ok: true }); });
  api.post('/sales/:id/folder/submit', (req, res) => {
    const { s, f } = openFolder(req);
    if (!f.complete) fail(400, `Carpeta incompleta: ${f.items.filter((i) => i.missing.length).map((i) => i.name.split(/[:(,]/)[0].trim()).join('; ')}`);
    db.tx(() => { setFolder(s.id, { status: 'presentada', submitted_at: now(), return_reason: null }); logActivity(db, s.lead_id, req.user.id, 'sistema', 'Carpeta presentada a Administración'); audit(db, req.user, 'presentar', 'carpeta', s.id); });
    res.json({ ok: true });
  });
  api.post('/sales/:id/folder/review', (req, res) => {
    const s = saleFor(req), f = folder(db, s.id), ok = req.body?.approve === true, reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (ok ? f.status !== 'presentada' : !['presentada', 'aprobada'].includes(f.status)) fail(400, 'La carpeta no está para revisar');
    if (!ok && !reason) fail(400, 'Indicá qué falta corregir');
    db.tx(() => {
      setFolder(s.id, { status: ok ? 'aprobada' : 'devuelta', reviewed_at: now(), reviewed_by: req.user.id, return_reason: ok ? null : reason });
      if (!ok && s.user_id) db.insert('tasks', { lead_id: s.lead_id, user_id: s.user_id, kind: 'otro', title: `Corregir carpeta de la venta #${s.id}: ${reason}`.slice(0, 500), due_at: now().slice(0, 16), created_at: now() });
      logActivity(db, s.lead_id, req.user.id, 'sistema', ok ? 'Carpeta aprobada' : `Carpeta devuelta: ${reason}`); audit(db, req.user, ok ? 'aprobar' : 'devolver', 'carpeta', s.id, { reason });
    });
    res.json({ ok: true });
  });
  const needFolder = (s) => { if (s.folder !== 'aprobada') fail(400, 'Primero hay que aprobar la carpeta comercial'); };
  api.post('/sales/:id/steps/:step', (req, res) => {
    const s = saleFor(req), done = !!req.body?.done;
    needFolder(s);
    const st = db.get('SELECT * FROM sale_steps WHERE id=? AND sale_id=?', Number(req.params.step) || 0, s.id) || fail(404, 'No encontrado');
    db.update('sale_steps', st.id, { done_at: done ? now() : null, done_by: done ? req.user.id : null });
    audit(db, req.user, done ? 'completar' : 'reabrir', 'sale_steps', st.id, { sale_id: s.id, name: st.name });
    res.json({ ok: true });
  });
  api.post('/sales/:id/payments', (req, res) => {
    const id = db.tx(() => {
      const s = saleFor(req), b = req.body || {}, amount = Number(b.amount);
      if (!['seña', 'efectivo', 'transferencia', 'financiacion', 'cheque', 'devolucion'].includes(b.kind)) fail(400, 'Tipo de pago inválido');
      if (!(amount > 0) || !['USD', 'ARS'].includes(b.currency)) fail(400, 'Importe o moneda inválidos');
      const same = b.currency === s.currency, fx = same ? 1 : Number(b.fx_rate);
      if (!(fx > 0 && Number.isFinite(fx))) fail(400, 'Indicá la cotización del dólar');
      const sign = b.kind === 'devolucion' ? -1 : 1;
      const applied = sign * Math.round((same ? amount : s.currency === 'USD' ? amount / fx : amount * fx) * 100) / 100;
      if (!applied) fail(400, 'El importe aplicado es cero');
      if (applied > s.balance + 0.01) fail(400, `Supera el saldo (${s.currency} ${s.balance})`);
      const paid = s.price - s.trade_in - s.balance;
      if (applied < 0 && -applied > paid + 0.01) fail(400, 'La devolución supera lo cobrado');
      const pid = db.insert('payments', { sale_id: s.id, kind: b.kind, amount: sign * amount, currency: b.currency, fx_rate: fx, applied, reference: String(b.reference || '').slice(0, 200) || null, user_id: req.user.id, created_at: now() });
      audit(db, req.user, 'crear', 'payments', pid, { sale_id: s.id, applied });
      return pid;
    });
    res.status(201).json({ id });
  });
  api.post('/sales/:id/payments/:pid/void', (req, res) => {
    const s = saleFor(req);
    const p = db.get('SELECT * FROM payments WHERE id=? AND sale_id=? AND voided_at IS NULL', Number(req.params.pid) || 0, s.id) || fail(404, 'No encontrado');
    db.update('payments', p.id, { voided_at: now() }); audit(db, req.user, 'anular', 'payments', p.id, { sale_id: s.id });
    res.json({ ok: true });
  });
  api.post('/sales/:id/deliver', (req, res) => {
    db.tx(() => {
      const s = saleFor(req);
      needFolder(s);
      if (s.stage) fail(400, `Falta completar: ${s.stage}`);
      if (Math.abs(s.balance) > 0.01) fail(400, `Hay un saldo de ${s.currency} ${s.balance}`);
      db.update('sales', s.id, { status: 'entregada', delivered_at: now() });
      db.update('vehicles', s.vehicle_id, { status: 'entregado' });
      newSurvey(db, 'venta', s.contact_id, { sale_id: s.id });
      logActivity(db, s.lead_id, req.user.id, 'sistema', 'Unidad entregada');
      emit(db, 'entrega', s.lead_id);
      audit(db, req.user, 'entregar', 'sales', s.id);
    });
    res.json({ ok: true });
  });
  api.post('/sales/:id/cancel', (req, res) => {
    allow(req.user, 'admin', 'gerente');
    db.tx(() => {
      const s = saleFor(req), reason = String(req.body?.reason || '').trim().slice(0, 500) || fail(400, 'Indicá el motivo');
      if (Math.abs(s.price - s.trade_in - s.balance) > 0.01) fail(400, 'Primero registrá la devolución de lo cobrado');
      const a = db.get('SELECT a.id,a.status FROM quotes q JOIN appraisals a ON a.id=q.appraisal_id WHERE q.id=?', s.quote_id);
      if (a?.status === 'ingresado') fail(400, 'El usado ya ingresó a stock; resolvelo antes de anular');
      if (a) db.update('appraisals', a.id, { status: 'tasado' });
      db.update('sales', s.id, { status: 'anulada', cancel_reason: reason });
      db.update('vehicles', s.vehicle_id, { status: 'disponible' });
      const other = db.get(`SELECT 1 FROM leads WHERE contact_id=? AND id<>? AND status NOT IN ('ganado','perdido')`, s.contact_id, s.lead_id);
      if (other) db.update('leads', s.lead_id, { status: 'perdido', updated_at: now() });
      else db.update('leads', s.lead_id, { status: 'negociacion', closed_at: null, updated_at: now() });
      logActivity(db, s.lead_id, req.user.id, 'sistema', `Venta #${s.id} anulada: ${reason}`);
      audit(db, req.user, 'anular', 'sales', s.id, { reason });
    });
    res.json({ ok: true });
  });

  // Ficha 360: cada bloque respeta los permisos del usuario
  api.get('/contacts/:id/full', (req, res) => {
    const u = req.user, contact = getRow(db, u, 'contacts', req.params.id), out = { contact };
    for (const t of ['leads', 'sales']) if (can(u, t)) out[t] = listRows(db, u, t, { contact_id: contact.id }).rows;
    res.json(out);
  });

  // CRUD genérico
  const known = (n) => (Object.hasOwn(R, n) ? n : fail(404, 'No encontrado'));
  api.get('/:resource', (req, res) => {
    const name = known(req.params.resource);
    if (req.query.format !== 'csv') return res.json(listRows(db, req.user, name, req.query));
    allow(req.user, 'admin', 'gerente');
    const { rows } = listRows(db, req.user, name, { ...req.query, limit: 50000 }, 50000);
    audit(db, req.user, 'exportar', name, null, { n: rows.length });
    sendCsv(res, name, rows);
  });
  api.get('/:resource/:id', (req, res) => res.json(getRow(db, req.user, known(req.params.resource), req.params.id)));
  api.post('/:resource', (req, res) => res.status(201).json(saveRow(db, req.user, known(req.params.resource), null, req.body)));
  api.patch('/:resource/:id', (req, res) => res.json(saveRow(db, req.user, known(req.params.resource), Number(req.params.id) || fail(404, 'No encontrado'), req.body)));
  api.delete('/:resource/:id', (req, res) => { removeRow(db, req.user, known(req.params.resource), req.params.id); res.json({ ok: true }); });

  app.use((_req, _res) => fail(404, 'No encontrado'));
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'Pedido inválido' });
    if (/UNIQUE constraint/.test(err.message)) return res.status(409).json({ error: 'Ya existe un registro con esos datos' });
    console.error(err);
    res.status(500).json({ error: 'Error interno' });
  });
  return app;
}
