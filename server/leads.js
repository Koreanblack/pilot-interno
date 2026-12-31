import { now } from './db.js';
import { fail } from './auth.js';
import { emit } from './messaging.js';

export const BUSINESS = ['0km', 'usado', 'plan', 'flota'];

// Lleva teléfonos argentinos a 10 dígitos (área + número), sin 54, 9, 0 ni 15.
export function normPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '').replace(/^00/, '');
  if (d.length > 11 && d.startsWith('54')) d = d.slice(2).replace(/^9/, '');
  d = d.replace(/^0/, '');
  if (d.length === 12) for (const i of [2, 3, 4]) if (d.slice(i, i + 2) === '15') { d = d.slice(0, i) + d.slice(i + 2); break; }
  return d.length >= 6 ? d : null;
}
export const waNumber = (raw) => { const n = normPhone(raw); return n && (n.length === 10 ? `549${n}` : n); };

const text = (v, max = 500) => (v == null || typeof v === 'object' ? null : String(v).trim().slice(0, max) || null);

export function findContact(db, phone, email) {
  const n = normPhone(phone);
  return (n && db.get('SELECT * FROM contacts WHERE phone_norm=? ORDER BY id LIMIT 1', n))
    || (email && db.get('SELECT * FROM contacts WHERE email=? ORDER BY id LIMIT 1', email)) || null;
}

export function upsertContact(db, { name, phone, email }, userId) {
  phone = text(phone, 40); email = text(email, 200);
  if (!normPhone(phone) && !email) fail(400, 'Indicá un teléfono válido o un email');
  const c = findContact(db, phone, email);
  if (c) {
    const patch = {};
    if (!c.phone_norm && normPhone(phone)) Object.assign(patch, { phone, phone_norm: normPhone(phone) });
    if (!c.email && email) patch.email = email;
    db.update('contacts', c.id, patch);
    return c.id;
  }
  return db.insert('contacts', { name: text(name, 200) || phone || email, phone, phone_norm: normPhone(phone), email, created_by: userId, created_at: now() });
}

export function logActivity(db, lead_id, user_id, kind, body, extra = {}) {
  return db.insert('activities', { lead_id, user_id, kind, body, created_at: now(), ...extra });
}

export function nextSeller(db, branchId) {
  const u = db.get(`SELECT u.id,u.branch_id FROM users u WHERE u.role='vendedor' AND u.active=1 AND u.in_rotation=1 AND (? IS NULL OR u.branch_id=?) ORDER BY u.last_assigned,u.id LIMIT 1`, branchId ?? null, branchId ?? null);
  if (u) db.run('UPDATE users SET last_assigned=(SELECT MAX(last_assigned)+1 FROM users) WHERE id=?', u.id);
  return u;
}

export function assign(db, lead) {
  const rule = db.get(`SELECT * FROM assignment_rules WHERE active=1 AND (source_id IS NULL OR source_id=?) AND (model_id IS NULL OR model_id=?) ORDER BY position,id LIMIT 1`, lead.source_id ?? null, lead.model_id ?? null);
  if (rule?.target_user_id) {
    const u = db.get('SELECT id,branch_id FROM users WHERE id=? AND active=1', rule.target_user_id);
    if (u) return { user_id: u.id, branch_id: u.branch_id };
  }
  const branch = lead.branch_id || rule?.target_branch_id || null;
  const u = nextSeller(db, branch);
  return { user_id: u?.id ?? null, branch_id: branch ?? u?.branch_id ?? null };
}

export function firstContactTask(db, leadId, userId) {
  if (!userId) return;
  const min = Number(db.setting('sla_minutes')) || 30;
  db.insert('tasks', { lead_id: leadId, user_id: userId, kind: 'llamada', title: 'Primer contacto', due_at: now(min * 60e3).slice(0, 16), created_at: now() });
}

export const lookup = (db, table, v) => {
  if (!v) return null;
  // Las planillas de campañas traen «BYD BYD DOLPHIN MINI»: se ignora la marca repetida.
  if (table === 'models') {
    const n = String(v).trim().replace(/^(byd\s+)+/i, '');
    const m = db.get(`SELECT id FROM models WHERE active=1 AND (id=? OR name=? COLLATE NOCASE OR ? LIKE name||' %' OR name LIKE ?||' %') ORDER BY LENGTH(name) DESC LIMIT 1`, Number(v) || 0, n, n, n.replace(/[%_]/g, ''));
    return m?.id ?? null;
  }
  return db.get(`SELECT id FROM ${table} WHERE active=1 AND (id=? OR name=? COLLATE NOCASE) LIMIT 1`, Number(v) || 0, String(v).trim())?.id ?? null;
};

/** Alta única para todos los canales. Deduplica por teléfono/email contra oportunidades abiertas. */
export function intake(db, input, { user = null, manual = false, rules = true } = {}) {
  return db.tx(() => {
    const contact_id = upsertContact(db, input, user?.id);
    const message = text(input.message, 4000);
    const open = db.get(`SELECT l.*,u.name seller FROM leads l LEFT JOIN users u ON u.id=l.user_id WHERE contact_id=? AND status NOT IN ('ganado','perdido') ORDER BY l.id DESC LIMIT 1`, contact_id);
    if (open) {
      if (manual) fail(409, `Ese contacto ya tiene un lead abierto (#${open.id}) con ${open.seller || 'nadie asignado'}`);
      logActivity(db, open.id, null, 'sistema', `Volvió a consultar${message ? `: ${message}` : ''}`);
      db.update('leads', open.id, { updated_at: now() });
      return { id: open.id, duplicate: true };
    }
    const modelId = lookup(db, 'models', input.model_id ?? input.model);
    const lead = {
      contact_id, message, campaign: text(input.campaign, 200), model_id: modelId,
      source_id: lookup(db, 'sources', input.source_id ?? input.source),
      branch_id: lookup(db, 'branches', input.branch_id ?? input.branch),
      created_at: now(), updated_at: now(),
      business_type: BUSINESS.includes(input.business_type) ? input.business_type : '0km',
      consent_notify: input.consent_notify === true ? 1 : 0, consent_ads: input.consent_ads === true ? 1 : 0,
    };
    if (manual && user.role === 'vendedor') Object.assign(lead, { user_id: user.id, branch_id: user.branch_id });
    else {
      if (user?.role === 'supervisor') lead.branch_id = user.branch_id;
      Object.assign(lead, assign(db, lead));
    }
    const id = db.insert('leads', lead);
    logActivity(db, id, user?.id, 'sistema', `Lead ingresado${message ? `: ${message}` : ''}`);
    firstContactTask(db, id, lead.user_id);
    if (rules) emit(db, 'lead_creado', id);
    return { id, duplicate: false };
  });
}

/** Avisa al supervisor de la sucursal o, si no hay, a un gerente. */
export function notifyBoss(db, lead, title, exceptId = 0) {
  const boss = db.get(`SELECT id,name FROM users WHERE active=1 AND id<>? AND ((role='supervisor' AND branch_id=?) OR role='gerente') ORDER BY role='supervisor' DESC,id LIMIT 1`, exceptId, lead.branch_id);
  if (boss) db.insert('tasks', { lead_id: lead.id, user_id: boss.id, kind: 'otro', title, due_at: now().slice(0, 16), created_at: now() });
  return boss;
}
