import nodemailer from 'nodemailer';
import { now } from './db.js';
import { fail } from './auth.js';
import { waNumber, logActivity } from './leads.js';

export const waEnabled = () => !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID);
export const mailEnabled = () => !!(process.env.SMTP_HOST && process.env.SMTP_FROM);

export async function sendWhatsApp(phone, body) {
  if (!waEnabled()) fail(400, 'WhatsApp API no está configurado');
  const { WHATSAPP_TOKEN: t, WHATSAPP_PHONE_ID: id } = process.env, base = process.env.WHATSAPP_GRAPH_URL || 'https://graph.facebook.com/v23.0';
  const r = await fetch(`${base}/${id}/messages`, {
    method: 'POST', signal: AbortSignal.timeout(15000), headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: waNumber(phone), type: 'text', text: { body } }),
  }).catch(() => fail(502, 'No se pudo conectar con WhatsApp'));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) fail(502, `WhatsApp rechazó el envío: ${j.error?.message || r.status}`);
  return j.messages?.[0]?.id ?? null;
}

let transport;
export async function sendMail(to, subject, text) {
  if (!mailEnabled()) fail(400, 'El correo (SMTP) no está configurado');
  const e = process.env, port = Number(e.SMTP_PORT) || 587;
  transport ??= nodemailer.createTransport({ host: e.SMTP_HOST, port, secure: port === 465, connectionTimeout: 15000, auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS } : undefined });
  try { return (await transport.sendMail({ from: e.SMTP_FROM, to: { name: '', address: to }, subject, text })).messageId; }
  catch (x) { console.error('SMTP', x.message); fail(502, 'El servidor de correo rechazó el envío'); }
}

const fill = (t, l) => t.replaceAll('{nombre}', l.contact.split(' ')[0]).replaceAll('{modelo}', l.model || 'nuestros modelos').replaceAll('{vendedor}', l.seller || l.company);

/** Ejecuta las reglas de negocio de un evento. Cada resultado queda en el historial del lead. */
export async function runRules(db, event, leadId) {
  const l = db.get(`SELECT l.*,c.name contact,c.phone,c.email,c.marketing_opt_out,m.name model,u.name seller,(SELECT value FROM settings WHERE key='company') company FROM leads l JOIN contacts c ON c.id=l.contact_id LEFT JOIN models m ON m.id=l.model_id LEFT JOIN users u ON u.id=l.user_id WHERE l.id=?`, leadId);
  if (!l) return;
  const rules = db.all(`SELECT r.*,t.name tpl_name,t.subject,t.body FROM automation_rules r LEFT JOIN templates t ON t.id=r.template_id WHERE r.active=1 AND r.event=? AND (r.source_id IS NULL OR r.source_id=?) AND (r.business_type IS NULL OR r.business_type=?) ORDER BY r.id`, event, l.source_id, l.business_type);
  for (const r of rules) {
    try {
      if (r.action === 'tarea') {
        if (!l.user_id) fail(400, 'el lead no tiene vendedor');
        db.insert('tasks', { lead_id: l.id, user_id: l.user_id, kind: 'llamada', title: r.task_title, due_at: now(r.delay_minutes * 60e3).slice(0, 16), created_at: now() });
        logActivity(db, l.id, null, 'sistema', `Regla «${r.name}»: tarea creada`);
      } else {
        if (l.marketing_opt_out) fail(400, 'el cliente pidió no recibir mensajes');
        const to = r.action === 'email' ? l.email : l.phone, body = fill(r.body, l);
        if (!to) fail(400, `el cliente no tiene ${r.action === 'email' ? 'email' : 'teléfono'}`);
        const external_id = r.action === 'email' ? await sendMail(to, fill(r.subject || r.tpl_name, l), body) : await sendWhatsApp(to, body);
        logActivity(db, l.id, null, r.action, body, { direction: 'saliente', external_id });
      }
    } catch (e) { logActivity(db, l.id, null, 'sistema', `Regla «${r.name}» no ejecutada: ${e.message}`); }
  }
}
// Se difiere para correr después de que confirme la transacción en curso.
export const emit = (db, event, leadId) => setImmediate(() => runRules(db, event, leadId).catch((e) => console.error('Regla', e)));
