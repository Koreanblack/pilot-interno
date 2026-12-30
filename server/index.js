import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');
const { openDb, now } = await import('./db.js');
const { createApp } = await import('./app.js');
const { hashPassword, token } = await import('./auth.js');

const db = openDb();
if (!db.get('SELECT 1 FROM users LIMIT 1')) {
  const email = (process.env.ADMIN_EMAIL || 'admin@crm.local').toLowerCase(), pw = process.env.ADMIN_PASSWORD || token(12);
  db.insert('users', { name: 'Administrador', email, password_hash: hashPassword(pw), role: 'admin', in_rotation: 0, created_at: now() });
  console.log(`Administrador creado: ${email}${process.env.ADMIN_PASSWORD ? '' : ` / ${pw} (cambiala al ingresar)`}`);
}
const port = Number(process.env.PORT) || 3000;
const server = createApp(db).listen(port, () => console.log(`CRM en http://localhost:${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => { db.raw.close(); process.exit(0); }));
