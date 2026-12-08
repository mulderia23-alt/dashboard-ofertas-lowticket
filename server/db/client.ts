// Conexão com o banco.
// Produção (Vercel): Postgres via DATABASE_URL (Neon free tier), com migração
// automática na primeira requisição (drizzle migrate).
// Desenvolvimento/teste local: USE_PG_MEM=1 usa um Postgres em memória (pg-mem)
// e aplica os SQLs de ./drizzle na mão — sem precisar de banco real.
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { newDb } from 'pg-mem';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';

export type DB = NodePgDatabase<typeof schema>;

let dbInstance: DB | null = null;
let migrated = false;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../../drizzle');

export async function getDb(): Promise<DB> {
  if (dbInstance) return dbInstance;

  if (process.env.USE_PG_MEM === '1') {
    dbInstance = await initPgMem();
    return dbInstance;
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL não configurada. Crie o banco Neon gratuito e cadastre a variável (veja README.md).'
    );
  }
  const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false } });
  const db = drizzle(pool, { schema });
  dbInstance = db;

  if (!migrated) {
    migrated = true;
    try {
      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    } catch (e) {
      console.error('[dashboard] migrate falhou:', (e as Error).message);
    }
  }
  return db;
}

async function initPgMem(): Promise<DB> {
  const mem = newDb();
  const pg = mem.adapters.createPg();
  // Compatibilidade Drizzle ↔ pg-mem (só para teste local):
  // o Drizzle sempre envia `rowMode: 'array'` + um objeto `types` (getTypeParser)
  // em toda query, e o pg-mem não suporta nenhum dos dois. O wrapper remove
  // esses campos e converte as linhas-objeto do pg-mem em arrays na ordem das
  // colunas (Object.values preserva a ordem do SELECT), que é o que o Drizzle
  // espera no modo array. Em produção (Neon) isso não existe — o pg real
  // suporta tudo nativamente.
  function stripConfig(textOrConfig: any): { config: any; arrayMode: boolean } {
    if (textOrConfig && typeof textOrConfig === 'object') {
      const { types: _types, rowMode, ...rest } = textOrConfig;
      return { config: rest, arrayMode: rowMode === 'array' };
    }
    return { config: textOrConfig, arrayMode: false };
  }
  function toArrayRows(result: any, arrayMode: boolean): any {
    if (!arrayMode || !result || !Array.isArray(result.rows)) return result;
    return { ...result, rows: result.rows.map((row: any) => Object.values(row)) };
  }
  class PgMemPool extends pg.Pool {
    async query(textOrConfig: any, values?: any): Promise<any> {
      const { config, arrayMode } = stripConfig(textOrConfig);
      const result = await super.query(config, values);
      return toArrayRows(result, arrayMode);
    }
    async connect(): Promise<any> {
      const client = await super.connect();
      const origQuery = client.query.bind(client);
      client.query = ((textOrConfig: any, values?: any) => {
        const { config, arrayMode } = stripConfig(textOrConfig);
        const p = origQuery(config, values);
        return p instanceof Promise ? p.then((r: any) => toArrayRows(r, arrayMode)) : p;
      }) as typeof client.query;
      return client;
    }
  }
  const pool = new PgMemPool() as any;
  const db = drizzle(pool, { schema });

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  if (files.length === 0) {
    throw new Error('Nenhuma migração SQL encontrada em ./drizzle — rode `npm run db:generate`.');
  }
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    for (const stmt of sql.split('--> statement-breakpoint')) {
      const s = stmt.trim();
      if (s) await pool.query(s);
    }
  }
  return db;
}

// Sem seed automático: a carga inicial é feita por scripts/import-offers.ts
// (POST /api/sync/import) depois do deploy. Em dev, o mesmo script aponta
// para http://localhost:3000.
export async function seedIfEmpty(_db: DB): Promise<void> {}
