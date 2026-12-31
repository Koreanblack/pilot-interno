import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const TZ = process.env.TZ_CRM || 'America/Argentina/Buenos_Aires';
const fmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
// Todas las fechas se guardan en hora local del negocio: 'YYYY-MM-DDTHH:MM:SS'.
export const now = (offsetMs = 0) => fmt.format(new Date(Date.now() + offsetMs)).replace(' ', 'T');
export const today = (days = 0) => now(days * 864e5).slice(0, 10);

const SCHEMA = `
CREATE TABLE branches(id INTEGER PRIMARY KEY, name TEXT NOT NULL, address TEXT, phone TEXT, has_workshop INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, role TEXT NOT NULL, branch_id INTEGER REFERENCES branches(id), phone TEXT, active INTEGER NOT NULL DEFAULT 1, in_rotation INTEGER NOT NULL DEFAULT 1, last_assigned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE sources(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE loss_reasons(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE models(id INTEGER PRIMARY KEY, name TEXT NOT NULL, version TEXT, powertrain TEXT, list_price REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE contacts(id INTEGER PRIMARY KEY, name TEXT NOT NULL, doc TEXT, phone TEXT, phone_norm TEXT, email TEXT COLLATE NOCASE, address TEXT, city TEXT, birthdate TEXT, marketing_opt_out INTEGER NOT NULL DEFAULT 0, notes TEXT, created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL);
CREATE INDEX contacts_phone ON contacts(phone_norm);
CREATE INDEX contacts_email ON contacts(email);
CREATE TABLE leads(id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id), source_id INTEGER REFERENCES sources(id), model_id INTEGER REFERENCES models(id), branch_id INTEGER REFERENCES branches(id), user_id INTEGER REFERENCES users(id), status TEXT NOT NULL DEFAULT 'nuevo', temperature TEXT NOT NULL DEFAULT 'tibio', loss_reason_id INTEGER REFERENCES loss_reasons(id), campaign TEXT, message TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, first_contact_at TEXT, closed_at TEXT);
CREATE INDEX leads_contact ON leads(contact_id);
CREATE INDEX leads_user ON leads(user_id, status);
CREATE INDEX leads_created ON leads(created_at);
CREATE TABLE activities(id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id), user_id INTEGER REFERENCES users(id), kind TEXT NOT NULL, direction TEXT, body TEXT, external_id TEXT UNIQUE, created_at TEXT NOT NULL);
CREATE INDEX activities_lead ON activities(lead_id);
CREATE TABLE vehicles(id INTEGER PRIMARY KEY, condition TEXT NOT NULL DEFAULT '0km', model_id INTEGER REFERENCES models(id), description TEXT, year INTEGER, vin TEXT UNIQUE, plate TEXT, color TEXT, km INTEGER NOT NULL DEFAULT 0, branch_id INTEGER REFERENCES branches(id), status TEXT NOT NULL DEFAULT 'disponible', cost REAL, price REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD', arrived_at TEXT, published INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT NOT NULL);
CREATE TABLE tasks(id INTEGER PRIMARY KEY, lead_id INTEGER REFERENCES leads(id), user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT NOT NULL, vehicle_id INTEGER REFERENCES vehicles(id), done_at TEXT, outcome TEXT, created_at TEXT NOT NULL);
CREATE INDEX tasks_user ON tasks(user_id, done_at, due_at);
CREATE TABLE appraisals(id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id), user_id INTEGER REFERENCES users(id), description TEXT NOT NULL, year INTEGER, plate TEXT, km INTEGER, condition_notes TEXT, requested_price REAL, offered_price REAL, currency TEXT NOT NULL DEFAULT 'USD', status TEXT NOT NULL DEFAULT 'pendiente', vehicle_id INTEGER REFERENCES vehicles(id), created_at TEXT NOT NULL);
CREATE TABLE quotes(id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id), user_id INTEGER REFERENCES users(id), model_id INTEGER REFERENCES models(id), vehicle_id INTEGER REFERENCES vehicles(id), appraisal_id INTEGER REFERENCES appraisals(id), currency TEXT NOT NULL, list_price REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, extras REAL NOT NULL DEFAULT 0, extras_detail TEXT, price REAL NOT NULL, trade_in REAL NOT NULL DEFAULT 0, down_payment REAL NOT NULL DEFAULT 0, financed REAL NOT NULL DEFAULT 0, installments INTEGER NOT NULL DEFAULT 0, annual_rate REAL NOT NULL DEFAULT 0, installment_amount REAL NOT NULL DEFAULT 0, valid_until TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL);
CREATE TABLE sales(id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id), contact_id INTEGER NOT NULL REFERENCES contacts(id), user_id INTEGER REFERENCES users(id), branch_id INTEGER REFERENCES branches(id), vehicle_id INTEGER NOT NULL REFERENCES vehicles(id), quote_id INTEGER REFERENCES quotes(id), currency TEXT NOT NULL, price REAL NOT NULL, trade_in REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'activa', delivery_at TEXT, delivered_at TEXT, cancel_reason TEXT, notes TEXT, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX sales_vehicle ON sales(vehicle_id) WHERE status <> 'anulada';
CREATE UNIQUE INDEX sales_lead ON sales(lead_id) WHERE status <> 'anulada';
CREATE TABLE sale_steps(id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id), name TEXT NOT NULL, position INTEGER NOT NULL, done_at TEXT, done_by INTEGER REFERENCES users(id));
CREATE TABLE payments(id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id), kind TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, fx_rate REAL NOT NULL DEFAULT 1, applied REAL NOT NULL, reference TEXT, user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL, voided_at TEXT);
CREATE TABLE appointments(id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, contact_id INTEGER NOT NULL REFERENCES contacts(id), branch_id INTEGER NOT NULL REFERENCES branches(id), vehicle TEXT, plate TEXT, km INTEGER, service TEXT NOT NULL, starts_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pendiente', notes TEXT, created_at TEXT NOT NULL);
CREATE INDEX appointments_slot ON appointments(branch_id, starts_at);
CREATE TABLE work_orders(id INTEGER PRIMARY KEY, appointment_id INTEGER UNIQUE REFERENCES appointments(id), contact_id INTEGER NOT NULL REFERENCES contacts(id), branch_id INTEGER NOT NULL REFERENCES branches(id), vehicle TEXT NOT NULL, plate TEXT, km INTEGER, complaint TEXT NOT NULL, diagnosis TEXT, technician TEXT, status TEXT NOT NULL DEFAULT 'recibido', currency TEXT NOT NULL DEFAULT 'ARS', promised_at TEXT, created_at TEXT NOT NULL, closed_at TEXT);
CREATE TABLE work_order_items(id INTEGER PRIMARY KEY, work_order_id INTEGER NOT NULL REFERENCES work_orders(id), kind TEXT NOT NULL, description TEXT NOT NULL, qty REAL NOT NULL, unit_price REAL NOT NULL);
CREATE TABLE surveys(id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, contact_id INTEGER NOT NULL REFERENCES contacts(id), sale_id INTEGER REFERENCES sales(id), work_order_id INTEGER REFERENCES work_orders(id), score INTEGER, comment TEXT, answered_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE claims(id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id), survey_id INTEGER REFERENCES surveys(id), user_id INTEGER REFERENCES users(id), subject TEXT NOT NULL, description TEXT, priority TEXT NOT NULL DEFAULT 'media', status TEXT NOT NULL DEFAULT 'abierto', resolution TEXT, created_at TEXT NOT NULL, resolved_at TEXT);
CREATE TABLE goals(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), month TEXT NOT NULL, target INTEGER NOT NULL, UNIQUE(user_id, month));
CREATE TABLE templates(id INTEGER PRIMARY KEY, name TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE assignment_rules(id INTEGER PRIMARY KEY, position INTEGER NOT NULL DEFAULT 1, source_id INTEGER REFERENCES sources(id), model_id INTEGER REFERENCES models(id), target_branch_id INTEGER REFERENCES branches(id), target_user_id INTEGER REFERENCES users(id), active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE api_keys(id INTEGER PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, source_id INTEGER REFERENCES sources(id), active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE audit(id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER, detail TEXT, created_at TEXT NOT NULL);
`;

const BASE = `
INSERT INTO sources(name) VALUES ('Salón'),('Sitio web'),('WhatsApp'),('Facebook'),('Instagram'),('Mercado Libre'),('Teléfono'),('Referido'),('Evento'),('Importación');
INSERT INTO loss_reasons(name) VALUES ('Precio'),('Compró otra marca'),('Sin financiación'),('Plazo de entrega'),('Tasación del usado'),('No responde'),('Datos erróneos'),('Desistió de la compra');
INSERT INTO models(name,powertrain) VALUES ('Dolphin Mini','Eléctrico'),('Yuan Pro','Eléctrico'),('Song Pro DM-i','Híbrido enchufable');
INSERT INTO templates(name,body) VALUES
 ('Primer contacto','Hola {nombre}, soy {vendedor} de BYD Grupo Jack. Recibimos tu consulta por {modelo}. ¿Te viene bien que te cuente más?'),
 ('Invitación a test drive','Hola {nombre}, ¿querés coordinar un test drive del {modelo}? Decime qué día te queda cómodo.'),
 ('Seguimiento','Hola {nombre}, soy {vendedor} de BYD Grupo Jack. ¿Pudiste ver la propuesta que te envié?');
INSERT INTO settings(key,value) VALUES ('sla_minutes','30'),('max_discount_pct','3'),('slot_capacity','2'),('company','BYD Grupo Jack'),
 ('wa_autoreply','¡Hola! Gracias por escribir a BYD Grupo Jack. Un asesor te responde en breve.');
`;

// Cambios posteriores: agregar siempre al final, nunca editar una versión publicada.
const V2 = `
ALTER TABLE contacts ADD COLUMN company TEXT;
ALTER TABLE leads ADD COLUMN business_type TEXT NOT NULL DEFAULT '0km';
ALTER TABLE leads ADD COLUMN quality TEXT;
ALTER TABLE leads ADD COLUMN qualified_at TEXT;
ALTER TABLE leads ADD COLUMN needs TEXT;
ALTER TABLE leads ADD COLUMN consent_notify INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN consent_ads INTEGER NOT NULL DEFAULT 0;
ALTER TABLE templates ADD COLUMN subject TEXT;
CREATE TABLE favorites(user_id INTEGER NOT NULL REFERENCES users(id), lead_id INTEGER NOT NULL REFERENCES leads(id), PRIMARY KEY(user_id, lead_id)) WITHOUT ROWID;
CREATE TABLE documents(id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id), name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL);
CREATE INDEX documents_lead ON documents(lead_id);
CREATE TABLE automation_rules(id INTEGER PRIMARY KEY, name TEXT NOT NULL, event TEXT NOT NULL, source_id INTEGER REFERENCES sources(id), business_type TEXT, action TEXT NOT NULL, template_id INTEGER REFERENCES templates(id), task_title TEXT, delay_minutes INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
INSERT OR IGNORE INTO sources(name) VALUES ('TikTok'),('Chatbot');
INSERT INTO models(name) SELECT 'Shark' WHERE NOT EXISTS(SELECT 1 FROM models WHERE name='Shark');
`;

// V3: se retiran taller, reclamos y marketing. Sus tablas quedan sin uso para no borrar datos.
const V3 = `
CREATE TABLE sale_folders(sale_id INTEGER PRIMARY KEY REFERENCES sales(id), status TEXT NOT NULL DEFAULT 'borrador', sale_type TEXT NOT NULL DEFAULT 'contado', mail_sent INTEGER NOT NULL DEFAULT 0, cancel_date TEXT, boleto_signed INTEGER NOT NULL DEFAULT 0, boleto_changed INTEGER NOT NULL DEFAULT 0, co_owner INTEGER NOT NULL DEFAULT 0, reservation_amount REAL, reservation_currency TEXT NOT NULL DEFAULT 'USD', reservation_fx REAL, payments_named INTEGER NOT NULL DEFAULT 0, submitted_at TEXT, reviewed_at TEXT, reviewed_by INTEGER REFERENCES users(id), return_reason TEXT);
INSERT INTO sale_folders(sale_id) SELECT id FROM sales WHERE status='activa';
CREATE TABLE folder_docs(id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id), item TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL);
CREATE INDEX folder_docs_sale ON folder_docs(sale_id);
ALTER TABLE vehicles ADD COLUMN origin TEXT;
ALTER TABLE vehicles ADD COLUMN location TEXT;
ALTER TABLE api_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'leads';
CREATE TABLE stock_imports(id INTEGER PRIMARY KEY, filename TEXT, user_id INTEGER REFERENCES users(id), total INTEGER, created INTEGER, updated INTEGER, removed INTEGER, created_at TEXT NOT NULL);
UPDATE users SET active=0 WHERE role='postventa';
DELETE FROM settings WHERE key='slot_capacity';
`;

export function openDb(path = process.env.DB_PATH || './data/crm.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  const cache = new Map();
  const st = (sql) => {
    let s = cache.get(sql);
    if (!s) { s = raw.prepare(sql); if (cache.size < 500) cache.set(sql, s); }
    return s;
  };
  let depth = 0;
  const db = {
    raw,
    all: (sql, ...p) => st(sql).all(...p),
    get: (sql, ...p) => st(sql).get(...p),
    run: (sql, ...p) => st(sql).run(...p),
    insert(table, row) {
      const k = Object.keys(row);
      return Number(st(`INSERT INTO ${table}(${k}) VALUES (${k.map(() => '?')})`).run(...k.map((x) => row[x] ?? null)).lastInsertRowid);
    },
    update(table, id, row) {
      const k = Object.keys(row);
      if (k.length) st(`UPDATE ${table} SET ${k.map((x) => `${x}=?`)} WHERE id=?`).run(...k.map((x) => row[x] ?? null), id);
    },
    // Síncrono: cada transacción corre entera sin intercalarse con otra petición.
    tx(fn) {
      if (depth) return fn();
      raw.exec('BEGIN IMMEDIATE'); depth++;
      try { const r = fn(); raw.exec('COMMIT'); return r; }
      catch (e) { raw.exec('ROLLBACK'); throw e; }
      finally { depth--; }
    },
    setting: (key) => st('SELECT value FROM settings WHERE key=?').get(key)?.value,
  };
  const { user_version: v } = raw.prepare('PRAGMA user_version').get();
  if (v < 1) db.tx(() => raw.exec(SCHEMA + BASE + 'PRAGMA user_version=1;'));
  if (v < 2) db.tx(() => raw.exec(`${V2}PRAGMA user_version=2;`));
  if (v < 3) db.tx(() => raw.exec(`${V3}PRAGMA user_version=3;`));
  return db;
}
