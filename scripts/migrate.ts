// Roda as migrações do Drizzle no banco de DATABASE_URL (uso único no deploy).
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL não configurada.');
  process.exit(1);
}
const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false } });
const db = drizzle(pool);
await migrate(db, { migrationsFolder: path.resolve(__dirname, '../drizzle') });
console.log('Migrações aplicadas.');
await pool.end();
