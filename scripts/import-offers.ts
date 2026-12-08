// Carga inicial das 86 ofertas no app já deployado.
// Lê data/offers.json + as imagens em data/seed-images/ (locais e as
// recuperadas por og:image) e chama POST /api/sync/import.
// Uso:
//   APP_URL=https://<seu-app>.vercel.app MUSE_SYNC_TOKEN=<token> npm run import:offers
// Sem APP_URL, aponta para http://localhost:3000 (dev com pg-mem).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');

const APP_URL = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const TOKEN = process.env.MUSE_SYNC_TOKEN;
if (!TOKEN) {
  console.error('MUSE_SYNC_TOKEN não definido. Ex.: MUSE_SYNC_TOKEN=<token> APP_URL=<url> npm run import:offers');
  process.exit(1);
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif' };

// Mapeia as 5 imagens locais (nomes descritivos) para os ids das ofertas.
const LOCAL_SEED_MAP: Record<string, number> = {
  'oferta-67-trigger-points.png': 67,
  'oferta-70-bordado.png': 70,
  'oferta-72-cortes.png': 72,
  'oferta-73-massagem.png': 73,
  'oferta-78-acervo-cartonagem-pro.png': 78
};

function loadImages(): Map<number, { imageBase64: string; mimeType: string }> {
  const map = new Map<number, { imageBase64: string; mimeType: string }>();
  const dir = path.join(DATA, 'seed-images');
  if (!fs.existsSync(dir)) return map;
  for (const file of fs.readdirSync(dir)) {
    const full = path.join(dir, file);
    if (!fs.statSync(full).isFile()) continue;
    const ext = path.extname(file).toLowerCase();
    if (!MIME[ext]) continue;
    let id: number | undefined;
    if (LOCAL_SEED_MAP[file]) id = LOCAL_SEED_MAP[file];
    else {
      const m = /^(\d+)\.(png|jpg|webp|gif|avif)$/.exec(file);
      if (m) id = parseInt(m[1], 10);
    }
    if (!id) continue;
    map.set(id, { imageBase64: fs.readFileSync(full).toString('base64'), mimeType: MIME[ext] });
  }
  return map;
}

async function main() {
  const offers = JSON.parse(fs.readFileSync(path.join(DATA, 'offers.json'), 'utf8')) as Array<Record<string, unknown>>;
  const images = loadImages();
  let withImage = 0;
  const payload = offers.map((o) => {
    const img = images.get(o.id as number);
    if (img) {
      withImage++;
      return { ...o, ...img };
    }
    return o;
  });
  console.log(`[import] ${offers.length} ofertas, ${withImage} com imagem (bytes no repo), ${offers.length - withImage} sem imagem.`);
  const res = await fetch(`${APP_URL}/api/sync/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ offers: payload })
  });
  const data = await res.json();
  console.log(`[import] HTTP ${res.status}`, JSON.stringify(data));
  if (!res.ok) process.exit(1);
}

await main();
