// Copia consistente aun con la app en uso: npm run backup -- /ruta/destino.db
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
if (existsSync('.env')) process.loadEnvFile('.env');
const src = process.env.DB_PATH || './data/crm.db';
const out = process.argv[2] || `${src}.${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.bak.db`;
if (existsSync(out)) throw new Error(`Ya existe ${out}`);
new DatabaseSync(src).prepare('VACUUM INTO ?').run(out);
console.log(`Copia creada: ${out}`);
