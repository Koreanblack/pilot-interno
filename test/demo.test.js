import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';

test('la demo carga en una base nueva', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-')), DB_PATH = join(dir, 'demo.db');
  try {
    execFileSync(process.execPath, ['server/demo.js'], { env: { ...process.env, DB_PATH }, stdio: 'pipe' });
    const db = openDb(DB_PATH);
    assert.equal(db.get('SELECT COUNT(*) n FROM leads').n, 28); assert.equal(db.get('SELECT COUNT(*) n FROM models WHERE list_price=0').n, 0);
    db.raw.close();
  } finally { rmSync(dir, { recursive: true }); }
});
