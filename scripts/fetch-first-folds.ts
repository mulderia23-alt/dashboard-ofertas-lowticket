// Recuperação das imagens da 1ª dobra por og:image / twitter:image.
// Para cada oferta SEM imagem local em data/seed-images/, busca a sales_url,
// extrai og:image ou twitter:image e baixa a imagem (máx. 10 MB) para
// data/seed-images/<id>.<ext>. As 5 imagens locais (ids 67, 70, 72, 73, 78)
// já estão na pasta e são puladas. O que não for recuperado fica "sem imagem"
// no app — nenhuma imagem é inventada.
// Uso: npm run fetch:first-folds
// Saída: data/seed-images/report.json com o resultado por oferta.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const OUT = path.join(DATA, 'seed-images');

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const CONCURRENCY = 4;

type Offer = { id: number; sales_url: string; title: string };
type Result = { id: number; status: 'local' | 'ok' | 'failed'; file?: string; reason?: string; og?: string };

function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,image/*,*/*' }, signal: ctrl.signal, redirect: 'follow' }).finally(() =>
    clearTimeout(t)
  );
}

function extractOgImage(html: string, base: string): string | null {
  const metas = [...html.matchAll(/<meta[^>]+>/gi)].map((m) => m[0]);
  for (const tag of metas) {
    const prop = /property=["'](og:image|twitter:image)["']/i.exec(tag) || /name=["'](twitter:image)["']/i.exec(tag);
    if (!prop) continue;
    const content = /content=["']([^"']+)["']/i.exec(tag);
    if (content?.[1]) {
      try {
        return new URL(content[1].trim(), base).toString();
      } catch {
        return content[1].trim();
      }
    }
  }
  return null;
}

function extFrom(url: string, mime: string | null): string {
  const clean = url.split('?')[0].toLowerCase();
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif']) {
    if (clean.endsWith(ext)) return ext === '.jpeg' ? '.jpg' : ext;
  }
  if (mime?.includes('png')) return '.png';
  if (mime?.includes('webp')) return '.webp';
  if (mime?.includes('gif')) return '.gif';
  if (mime?.includes('avif')) return '.avif';
  return '.jpg';
}

async function processOffer(o: Offer): Promise<Result> {
  // Imagens locais (nomes descritivos oferta-<id>-*.png ou <id>.<ext>).
  const localFiles = fs.readdirSync(OUT);
  if (localFiles.some((f) => f.startsWith(`oferta-${o.id}-`)) || localFiles.some((f) => new RegExp(`^${o.id}\\.(png|jpg|webp|gif|avif)$`).test(f))) {
    const file = localFiles.find((f) => f.startsWith(`oferta-${o.id}-`)) || `${o.id}.png`;
    return { id: o.id, status: 'local', file };
  }
  try {
    const res = await fetchWithTimeout(o.sales_url, TIMEOUT_MS);
    if (!res.ok) return { id: o.id, status: 'failed', reason: `HTTP ${res.status} na sales_url` };
    const html = await res.text();
    const og = extractOgImage(html, o.sales_url);
    if (!og) return { id: o.id, status: 'failed', reason: 'sem og:image/twitter:image' };
    const img = await fetchWithTimeout(og, TIMEOUT_MS);
    if (!img.ok) return { id: o.id, status: 'failed', reason: `og:image HTTP ${img.status}`, og };
    const buf = Buffer.from(await img.arrayBuffer());
    if (buf.length > MAX_BYTES) return { id: o.id, status: 'failed', reason: `og:image > 10 MB (${buf.length} bytes)`, og };
    if (buf.length < 1024) return { id: o.id, status: 'failed', reason: `og:image muito pequena (${buf.length} bytes)`, og };
    const ext = extFrom(og, img.headers.get('content-type'));
    const file = `${o.id}${ext}`;
    fs.writeFileSync(path.join(OUT, file), buf);
    return { id: o.id, status: 'ok', file, og };
  } catch (e) {
    return { id: o.id, status: 'failed', reason: (e as Error).name === 'AbortError' ? 'timeout 15s' : (e as Error).message };
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const offers: Offer[] = JSON.parse(fs.readFileSync(path.join(DATA, 'offers.json'), 'utf8'));
  const results: Result[] = [];
  for (let i = 0; i < offers.length; i += CONCURRENCY) {
    const batch = offers.slice(i, i + CONCURRENCY);
    const done = await Promise.all(batch.map(processOffer));
    results.push(...done);
    for (const r of done) {
      console.log(`#${r.id} ${r.status}${r.file ? ' -> ' + r.file : ''}${r.reason ? ' — ' + r.reason : ''}`);
    }
  }
  const summary = {
    total: offers.length,
    local: results.filter((r) => r.status === 'local').length,
    recovered: results.filter((r) => r.status === 'ok').length,
    failed: results.filter((r) => r.status === 'failed').length,
    withImage: results.filter((r) => r.status !== 'failed').length,
    withoutImage: results.filter((r) => r.status === 'failed').length,
    failedIds: results.filter((r) => r.status === 'failed').map((r) => r.id),
    results
  };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ total: summary.total, local: summary.local, recovered: summary.recovered, failed: summary.failed, withImage: summary.withImage, withoutImage: summary.withoutImage }, null, 2));
}

await main();
