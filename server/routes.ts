// API do Dashboard de Ofertas Lowticket.
// Sem login na UI (igual ao artefato). As rotas /sync/* são protegidas por
// Bearer token (MUSE_SYNC_TOKEN) — veja README.md.
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DB } from './db/client.js';
import * as schema from './db/schema.js';
import { sendJson, sendError, readJsonBody, apiPath, queryParams, type ReqLike, type ResLike } from './lib/http.js';
import { movementLine, priorityLine, upsertNoteLine, parseMovementFromNotes, parsePriorityFromNotes, MOVEMENT_LINE, PRIORITY_LINE } from './lib/notes.js';

type Handler = (db: DB, req: ReqLike, res: ResLike, params: Record<string, string>) => Promise<void>;

const routes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [];

function route(method: string, pattern: string, handler: Handler) {
  const regex = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, '([^/]+)') + '$');
  routes.push({ method, pattern: regex, handler });
}

function matchPattern(pattern: RegExp, path: string): Record<string, string> | null {
  const m = path.match(pattern);
  if (!m) return null;
  const names = [...pattern.source.matchAll(/\(\[\^\/\]\+\)/g)].length;
  void names;
  return { '0': m[1] ?? '', '1': m[2] ?? '' };
}

// ------------------------------------------------------------------ helpers
const COUNTRIES = ['BR', 'MX', 'US', 'IT', 'PT'] as const;
const FORMATS = ['PDF', 'Mapa visual', 'Atlas', 'Info-app', 'Aplicativo'] as const;
const FUNNELS = ['Pagina', 'VSL', 'TSL', 'Quiz'] as const;
const STATUSES = ['nova', 'analisando', 'modelar', 'modelada', 'descartada'] as const;

const offerInput = z.object({
  title: z.string().trim().min(1, 'Título é obrigatório'),
  advertiser: z.string().trim().default(''),
  country: z.enum(COUNTRIES).default('BR'),
  format: z.enum(FORMATS).default('PDF'),
  funnel: z.enum(FUNNELS).default('Pagina'),
  price_text: z.string().trim().default(''),
  price_value: z.number().nullable().optional(),
  creatives_count: z.number().int().min(0).default(0),
  days_active: z.number().int().min(0).default(0),
  ad_start_date: z.string().trim().default(''),
  keyword: z.string().trim().default(''),
  language: z.string().trim().default(''),
  library_url: z.string().trim().url('Link da Biblioteca inválido'),
  sales_url: z.string().trim().url('Link da página/VSL/TSL/quiz inválido'),
  notes: z.string().default(''),
  status: z.enum(STATUSES).default('nova'),
  is_favorite: z.boolean().default(false),
  image_blob_key: z.string().default(''),
  imageBase64: z.string().optional(),
  mimeType: z.string().optional()
});

const offerPatch = offerInput.partial();

type OfferRow = typeof schema.offers.$inferSelect;

function publicOffer(o: OfferRow) {
  // Formato público = o mesmo do offers.json do artefato (snake_case).
  // Fallback de leitura: se as colunas dedicadas de movimento/prioridade
  // estiverem nulas (ex.: import antigo), deriva da linha correspondente
  // no notes — a aba lê sempre o valor efetivo, nunca inventa dado.
  const mov = o.movementDelta != null ? { delta: o.movementDelta, date: o.movementDate } : parseMovementFromNotes(o.notes);
  const pri = o.priorityRank != null ? { rank: o.priorityRank, reason: o.priorityReason } : parsePriorityFromNotes(o.notes);
  return {
    id: o.id,
    title: o.title,
    advertiser: o.advertiser,
    country: o.country,
    format: o.format,
    funnel: o.funnel,
    price_text: o.priceText,
    // price_value é `real` (float32) no Postgres: 19.9 volta como
    // 19.899999618530273. Arredonda para 2 casas na saída da API.
    price_value: o.priceValue != null ? Math.round(o.priceValue * 100) / 100 : null,
    creatives_count: o.creativesCount,
    days_active: o.daysActive,
    ad_start_date: o.adStartDate,
    keyword: o.keyword,
    language: o.language,
    library_url: o.libraryUrl,
    sales_url: o.salesUrl,
    notes: o.notes,
    status: o.status,
    is_favorite: o.isFavorite,
    image_blob_key: o.imageBlobKey,
    movement_delta: mov?.delta ?? null,
    movement_date: mov?.date ?? null,
    priority_rank: pri?.rank ?? null,
    priority_reason: pri?.reason ?? null,
    created_at: o.createdAt,
    updated_at: o.updatedAt,
    has_image: !!o.imageData,
    image_url: o.imageData ? `/api/images/${o.id}` : null
  };
}

function isValidUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

async function checkDuplicate(db: DB, libraryUrl: string, salesUrl: string, excludeId?: number) {
  const rows = await db
    .select()
    .from(schema.offers)
    .where(or(eq(schema.offers.libraryUrl, libraryUrl), eq(schema.offers.salesUrl, salesUrl)));
  const clash = rows.find((r) => r.id !== excludeId);
  if (!clash) return null;
  return clash.libraryUrl === libraryUrl
    ? 'Já existe uma oferta com este link da Biblioteca.'
    : 'Já existe uma oferta com este link da página/VSL/TSL/quiz.';
}

function isPgMem(): boolean {
  return process.env.USE_PG_MEM === '1';
}

/** Próximo id no pg-mem (o pg-mem não suporta setval/ALTER SEQUENCE, então o
 *  serial não avança sozinho após inserts com id explícito). Em produção
 *  (Neon) o serial funciona nativamente e isto nunca é chamado. */
async function nextIdPgMem(db: DB): Promise<number> {
  const rows = await db.select({ m: sql<number>`max(${schema.offers.id})` }).from(schema.offers);
  return Number(rows[0]?.m ?? 0) + 1;
}

function startOfTodaySaoPaulo(): Date {
  // America/Sao_Paulo é UTC-3 o ano todo (sem horário de verão desde 2019).
  const now = new Date();
  const sp = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  sp.setUTCHours(0, 0, 0, 0);
  return new Date(sp.getTime() + 3 * 60 * 60 * 1000);
}

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function fetchWithTimeout(url: string, ms = 15000): Promise<Response> {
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

/** Baixa a og:image/twitter:image da página de venda. Lança Error com o motivo. */
async function fetchFirstFoldImage(salesUrl: string): Promise<{ buffer: Buffer; mime: string }> {
  let res: Response;
  try {
    res = await fetchWithTimeout(salesUrl);
  } catch (e) {
    throw new Error((e as Error).name === 'AbortError' ? 'timeout ao abrir a página de venda' : `não abriu a página de venda: ${(e as Error).message}`);
  }
  if (!res.ok) throw new Error(`página de venda retornou HTTP ${res.status}`);
  const html = await res.text();
  const og = extractOgImage(html, salesUrl);
  if (!og) throw new Error('página sem og:image nem twitter:image');
  let img: Response;
  try {
    img = await fetchWithTimeout(og);
  } catch (e) {
    throw new Error((e as Error).name === 'AbortError' ? 'timeout ao baixar a og:image' : `não baixou a og:image: ${(e as Error).message}`);
  }
  if (!img.ok) throw new Error(`og:image retornou HTTP ${img.status}`);
  const buffer = Buffer.from(await img.arrayBuffer());
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error(`og:image maior que 10 MB (${buffer.length} bytes)`);
  if (buffer.length < 1024) throw new Error(`og:image muito pequena (${buffer.length} bytes)`);
  return { buffer, mime: img.headers.get('content-type') || 'image/jpeg' };
}

function decodeImagePayload(body: { imageBase64?: unknown; mimeType?: unknown }): { buffer: Buffer; mime: string } {
  if (typeof body.imageBase64 !== 'string' || !body.imageBase64) throw new Error('imageBase64 é obrigatório.');
  const mime = typeof body.mimeType === 'string' && body.mimeType ? body.mimeType : 'image/png';
  if (!mime.startsWith('image/')) throw new Error('mimeType deve ser image/*.');
  const buffer = Buffer.from(body.imageBase64, 'base64');
  if (buffer.length === 0) throw new Error('imageBase64 inválida.');
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('Imagem maior que 10 MB.');
  return { buffer, mime };
}

// ------------------------------------------------------------------ /offers
route('GET', '/offers', async (db, req, res) => {
  const q = queryParams(req.url);
  const search = (q.get('q') || '').trim();
  const status = q.get('status') || '';
  const country = q.get('country') || '';
  const format = q.get('format') || '';
  const funnel = q.get('funnel') || '';
  const favorites = q.get('favorites') === '1';
  const sort = q.get('sort') || 'ranking';
  const page = Math.max(1, parseInt(q.get('page') || '1', 10) || 1);
  const perPage = Math.min(200, Math.max(1, parseInt(q.get('per_page') || '100', 10) || 100));

  const conds = [];
  if (search) {
    const like = `%${search}%`;
    conds.push(
      or(
        ilike(schema.offers.title, like),
        ilike(schema.offers.advertiser, like),
        ilike(schema.offers.keyword, like),
        ilike(schema.offers.notes, like)
      )
    );
  }
  if (status && (STATUSES as readonly string[]).includes(status)) conds.push(eq(schema.offers.status, status));
  if (country && (COUNTRIES as readonly string[]).includes(country)) conds.push(eq(schema.offers.country, country));
  if (format && (FORMATS as readonly string[]).includes(format)) conds.push(eq(schema.offers.format, format));
  if (funnel && (FUNNELS as readonly string[]).includes(funnel)) conds.push(eq(schema.offers.funnel, funnel));
  if (favorites) conds.push(eq(schema.offers.isFavorite, true));

  const where = conds.length ? and(...conds) : undefined;
  const orderBy =
    sort === 'recent'
      ? [desc(schema.offers.createdAt), desc(schema.offers.id)]
      : sort === 'creatives'
        ? [desc(schema.offers.creativesCount), desc(schema.offers.id)]
        : sort === 'days'
          ? [desc(schema.offers.daysActive), desc(schema.offers.id)]
          : sort === 'price'
            ? // `asc(sql`… NULLS LAST`)` gerava SQL inválido
              // (`price_value NULLS LAST asc`): o `asc` do Drizzle é
              // acrescentado DEPOIS do fragmento. A expressão SQL crua já
              // traz ASC + NULLS LAST na ordem certa do Postgres.
              [sql`${schema.offers.priceValue} ASC NULLS LAST`, desc(schema.offers.id)]
            : [desc(schema.offers.creativesCount), desc(schema.offers.daysActive), desc(schema.offers.id)];

  const totalRows = await db.select({ n: sql<number>`count(*)` }).from(schema.offers).where(where);
  const total = Number(totalRows[0]?.n ?? 0);
  const rows = await db
    .select()
    .from(schema.offers)
    .where(where)
    .orderBy(...orderBy)
    .limit(perPage)
    .offset((page - 1) * perPage);
  sendJson(res, 200, { ok: true, offers: rows.map(publicOffer), total, page, per_page: perPage });
});

route('GET', '/stats', async (db, _req, res) => {
  const rows = await db.select().from(schema.offers);
  const todayStart = startOfTodaySaoPaulo();
  const byCountry: Record<string, number> = {};
  const byFormat: Record<string, number> = {};
  let today = 0;
  let withImage = 0;
  let toModel = 0;
  let creativesSum = 0;
  for (const o of rows) {
    byCountry[o.country] = (byCountry[o.country] ?? 0) + 1;
    byFormat[o.format] = (byFormat[o.format] ?? 0) + 1;
    if (o.createdAt >= todayStart) today++;
    if (o.imageData) withImage++;
    if (o.status === 'modelar') toModel++;
    creativesSum += o.creativesCount;
  }
  sendJson(res, 200, {
    ok: true,
    total: rows.length,
    today,
    avg_creatives: rows.length ? Math.round((creativesSum / rows.length) * 10) / 10 : 0,
    to_model: toModel,
    by_country: byCountry,
    by_format: byFormat,
    with_image: withImage,
    without_image: rows.length - withImage
  });
});

route('GET', '/images/:id', async (db, _req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const [o] = await db.select().from(schema.offers).where(eq(schema.offers.id, id)).limit(1);
  if (!o || !o.imageData) return sendError(res, 404, 'Imagem não encontrada.');
  res.status(200);
  res.setHeader('Content-Type', o.imageMime || 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.end(o.imageData as unknown as string);
});

route('POST', '/offers', async (db, req, res) => {
  const body = await readJsonBody(req);
  const parsed = offerInput.safeParse(body);
  if (!parsed.success) return sendError(res, 400, parsed.error.issues.map((i) => i.message).join('; '));
  const v = parsed.data;
  const dup = await checkDuplicate(db, v.library_url, v.sales_url);
  if (dup) return sendError(res, 409, dup);
  let image: { buffer: Buffer; mime: string } | null = null;
  if (v.imageBase64) {
    try {
      image = decodeImagePayload(v as unknown as { imageBase64?: unknown; mimeType?: unknown });
    } catch (e) {
      return sendError(res, 400, (e as Error).message);
    }
  }
  const [created] = await db
    .insert(schema.offers)
    .values({
      ...(isPgMem() ? { id: await nextIdPgMem(db) } : {}),
      title: v.title,
      advertiser: v.advertiser,
      country: v.country,
      format: v.format,
      funnel: v.funnel,
      priceText: v.price_text,
      priceValue: v.price_value ?? null,
      creativesCount: v.creatives_count,
      daysActive: v.days_active,
      adStartDate: v.ad_start_date,
      keyword: v.keyword,
      language: v.language,
      libraryUrl: v.library_url,
      salesUrl: v.sales_url,
      notes: v.notes,
      status: v.status,
      isFavorite: v.is_favorite,
      imageBlobKey: v.image_blob_key,
      imageData: image?.buffer ?? null,
      imageMime: image?.mime ?? null
    })
    .returning();
  sendJson(res, 201, { ok: true, offer: publicOffer(created) });
});

route('PATCH', '/offers/:id', async (db, req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const body = await readJsonBody(req);
  const parsed = offerPatch.safeParse(body);
  if (!parsed.success) return sendError(res, 400, parsed.error.issues.map((i) => i.message).join('; '));
  const v = parsed.data;
  const [existing] = await db.select().from(schema.offers).where(eq(schema.offers.id, id)).limit(1);
  if (!existing) return sendError(res, 404, 'Oferta não encontrada.');
  const libraryUrl = v.library_url ?? existing.libraryUrl;
  const salesUrl = v.sales_url ?? existing.salesUrl;
  if (!isValidUrl(libraryUrl) || !isValidUrl(salesUrl)) return sendError(res, 400, 'Links devem ser URLs válidas.');
  const dup = await checkDuplicate(db, libraryUrl, salesUrl, id);
  if (dup) return sendError(res, 409, dup);
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  const map: Record<string, string> = {
    title: 'title', advertiser: 'advertiser', country: 'country', format: 'format', funnel: 'funnel',
    price_text: 'priceText', price_value: 'priceValue', creatives_count: 'creativesCount',
    days_active: 'daysActive', ad_start_date: 'adStartDate', keyword: 'keyword', language: 'language',
    library_url: 'libraryUrl', sales_url: 'salesUrl', notes: 'notes', status: 'status',
    is_favorite: 'isFavorite', image_blob_key: 'imageBlobKey'
  };
  for (const [k, col] of Object.entries(map)) {
    if (v[k as keyof typeof v] !== undefined) patch[col] = v[k as keyof typeof v] ?? null;
  }
  if (v.imageBase64) {
    try {
      const img = decodeImagePayload(v as unknown as { imageBase64?: unknown; mimeType?: unknown });
      patch.imageData = img.buffer;
      patch.imageMime = img.mime;
    } catch (e) {
      return sendError(res, 400, (e as Error).message);
    }
  }
  const [updated] = await db.update(schema.offers).set(patch).where(eq(schema.offers.id, id)).returning();
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('PATCH', '/offers/:id/status', async (db, req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const body = (await readJsonBody(req)) as { status?: unknown };
  const status = typeof body?.status === 'string' ? body.status : '';
  if (!(STATUSES as readonly string[]).includes(status)) return sendError(res, 400, 'Status inválido.');
  const [updated] = await db
    .update(schema.offers)
    .set({ status, updatedAt: new Date() })
    .where(eq(schema.offers.id, id))
    .returning();
  if (!updated) return sendError(res, 404, 'Oferta não encontrada.');
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('PATCH', '/offers/:id/favorite', async (db, req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const [existing] = await db.select().from(schema.offers).where(eq(schema.offers.id, id)).limit(1);
  if (!existing) return sendError(res, 404, 'Oferta não encontrada.');
  const [updated] = await db
    .update(schema.offers)
    .set({ isFavorite: !existing.isFavorite, updatedAt: new Date() })
    .where(eq(schema.offers.id, id))
    .returning();
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('DELETE', '/offers/:id', async (db, _req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const [deleted] = await db.delete(schema.offers).where(eq(schema.offers.id, id)).returning({ id: schema.offers.id });
  if (!deleted) return sendError(res, 404, 'Oferta não encontrada.');
  sendJson(res, 200, { ok: true, deleted_id: id });
});

route('POST', '/offers/:id/image', async (db, req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const body = (await readJsonBody(req)) as { imageBase64?: unknown; mimeType?: unknown };
  let img: { buffer: Buffer; mime: string };
  try {
    img = decodeImagePayload(body);
  } catch (e) {
    return sendError(res, 400, (e as Error).message);
  }
  const [updated] = await db
    .update(schema.offers)
    .set({ imageData: img.buffer, imageMime: img.mime, updatedAt: new Date() })
    .where(eq(schema.offers.id, id))
    .returning();
  if (!updated) return sendError(res, 404, 'Oferta não encontrada.');
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('DELETE', '/offers/:id/image', async (db, _req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const [updated] = await db
    .update(schema.offers)
    .set({ imageData: null, imageMime: null, imageBlobKey: '', updatedAt: new Date() })
    .where(eq(schema.offers.id, id))
    .returning();
  if (!updated) return sendError(res, 404, 'Oferta não encontrada.');
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('POST', '/offers/:id/image-from-url', async (db, req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const body = (await readJsonBody(req)) as { url?: unknown };
  const url = typeof body?.url === 'string' ? body.url : '';
  if (!isValidUrl(url)) return sendError(res, 400, 'URL inválida.');
  let imgRes: Response;
  try {
    imgRes = await fetchWithTimeout(url);
  } catch (e) {
    return sendError(res, 502, `Não baixou a imagem: ${(e as Error).message}`);
  }
  if (!imgRes.ok) return sendError(res, 502, `Imagem retornou HTTP ${imgRes.status}.`);
  const buffer = Buffer.from(await imgRes.arrayBuffer());
  if (buffer.length > MAX_IMAGE_BYTES) return sendError(res, 400, 'Imagem maior que 10 MB.');
  const [updated] = await db
    .update(schema.offers)
    .set({ imageData: buffer, imageMime: imgRes.headers.get('content-type') || 'image/jpeg', updatedAt: new Date() })
    .where(eq(schema.offers.id, id))
    .returning();
  if (!updated) return sendError(res, 404, 'Oferta não encontrada.');
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('POST', '/offers/:id/capture-first-fold', async (db, _req, res, params) => {
  const id = parseInt(params['0'], 10);
  if (!id) return sendError(res, 400, 'id inválido.');
  const [o] = await db.select().from(schema.offers).where(eq(schema.offers.id, id)).limit(1);
  if (!o) return sendError(res, 404, 'Oferta não encontrada.');
  try {
    const img = await fetchFirstFoldImage(o.salesUrl);
    const [updated] = await db
      .update(schema.offers)
      .set({ imageData: img.buffer, imageMime: img.mime, updatedAt: new Date() })
      .where(eq(schema.offers.id, id))
      .returning();
    sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
  } catch (e) {
    // Sem agente para tirar print: a falha fica registrada na resposta.
    sendJson(res, 200, { ok: false, error: `Falha de captura: ${(e as Error).message}` });
  }
});

route('POST', '/offers/capture-missing-first-folds', async (db, _req, res) => {
  const rows = await db.select().from(schema.offers);
  const missing = rows.filter((o) => !o.imageData);
  const captured: number[] = [];
  const failed: Array<{ id: number; error: string }> = [];
  for (let i = 0; i < missing.length; i += 4) {
    const batch = missing.slice(i, i + 4);
    const done = await Promise.all(
      batch.map(async (o) => {
        try {
          const img = await fetchFirstFoldImage(o.salesUrl);
          await db
            .update(schema.offers)
            .set({ imageData: img.buffer, imageMime: img.mime, updatedAt: new Date() })
            .where(eq(schema.offers.id, o.id));
          captured.push(o.id);
        } catch (e) {
          failed.push({ id: o.id, error: (e as Error).message });
        }
      })
    );
    void done;
  }
  sendJson(res, 200, { ok: true, attempted: missing.length, captured, failed });
});

// ------------------------------------------------------------------ sync
function syncAuthorized(req: ReqLike): boolean {
  const token = process.env.MUSE_SYNC_TOKEN;
  if (!token) return false;
  const auth = req.headers.authorization;
  const header = Array.isArray(auth) ? auth[0] : auth;
  return header === `Bearer ${token}`;
}

function requireSync(req: ReqLike, res: ResLike): boolean {
  if (!process.env.MUSE_SYNC_TOKEN) {
    sendError(res, 503, 'MUSE_SYNC_TOKEN não configurado no servidor.');
    return false;
  }
  if (!syncAuthorized(req)) {
    sendError(res, 401, 'Token de sync inválido ou ausente. Use Authorization: Bearer <MUSE_SYNC_TOKEN>.');
    return false;
  }
  return true;
}

async function findOfferByRef(db: DB, ref: { id?: number; library_url?: string; sales_url?: string }): Promise<OfferRow | null> {
  if (ref.id) {
    const [o] = await db.select().from(schema.offers).where(eq(schema.offers.id, ref.id)).limit(1);
    if (o) return o;
  }
  if (ref.library_url) {
    const [o] = await db.select().from(schema.offers).where(eq(schema.offers.libraryUrl, ref.library_url)).limit(1);
    if (o) return o;
  }
  if (ref.sales_url) {
    const [o] = await db.select().from(schema.offers).where(eq(schema.offers.salesUrl, ref.sales_url)).limit(1);
    if (o) return o;
  }
  return null;
}

const syncOfferInput = offerInput.extend({
  id: z.number().int().positive().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional()
});

async function upsertSyncOffer(db: DB, raw: unknown): Promise<{ id: number; created: boolean }> {
  // O offers.json traz null explícito em image_blob_key nas ofertas sem imagem;
  // null vira "ausente" para o Zod aplicar o default.
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v === null && k !== 'price_value') delete (raw as Record<string, unknown>)[k];
    }
  }
  const parsed = syncOfferInput.safeParse(raw);
  if (!parsed.success) throw new Error(`Oferta inválida: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const v = parsed.data;
  const notes = v.notes || '';
  const mov = parseMovementFromNotes(notes);
  const pri = parsePriorityFromNotes(notes);
  let image: { buffer: Buffer; mime: string } | null = null;
  if (v.imageBase64) image = decodeImagePayload(v as unknown as { imageBase64?: unknown; mimeType?: unknown });

  const existing = await findOfferByRef(db, { id: v.id, library_url: v.library_url, sales_url: v.sales_url });
  const values = {
    title: v.title,
    advertiser: v.advertiser,
    country: v.country,
    format: v.format,
    funnel: v.funnel,
    priceText: v.price_text,
    priceValue: v.price_value ?? null,
    creativesCount: v.creatives_count,
    daysActive: v.days_active,
    adStartDate: v.ad_start_date,
    keyword: v.keyword,
    language: v.language,
    libraryUrl: v.library_url,
    salesUrl: v.sales_url,
    notes,
    status: v.status,
    isFavorite: v.is_favorite,
    imageBlobKey: v.image_blob_key,
    movementDelta: mov?.delta ?? null,
    movementDate: mov?.date ?? null,
    priorityRank: pri?.rank ?? null,
    priorityReason: pri?.reason ?? null,
    updatedAt: v.updated_at ? new Date(v.updated_at) : new Date()
  };
  if (existing) {
    const patch: Record<string, unknown> = { ...values };
    if (image) {
      patch.imageData = image.buffer;
      patch.imageMime = image.mime;
    }
    const [updated] = await db.update(schema.offers).set(patch).where(eq(schema.offers.id, existing.id)).returning();
    return { id: updated.id, created: false };
  }
  const insertValues: Record<string, unknown> = { ...values };
  if (v.id) insertValues.id = v.id;
  else if (isPgMem()) insertValues.id = await nextIdPgMem(db);
  if (v.created_at) insertValues.createdAt = new Date(v.created_at);
  if (image) {
    insertValues.imageData = image.buffer;
    insertValues.imageMime = image.mime;
  }
  const [created] = await db.insert(schema.offers).values(insertValues as never).returning();
  return { id: created.id, created: true };
}

route('GET', '/sync/health', async (db, req, res) => {
  if (!requireSync(req, res)) return;
  const rows = await db.select({ n: sql<number>`count(*)` }).from(schema.offers);
  sendJson(res, 200, { ok: true, offers: Number(rows[0]?.n ?? 0) });
});

route('POST', '/sync/offers', async (db, req, res) => {
  if (!requireSync(req, res)) return;
  const body = await readJsonBody(req);
  const list = Array.isArray(body) ? body : [body];
  const created: number[] = [];
  const updated: number[] = [];
  for (const item of list) {
    try {
      const r = await upsertSyncOffer(db, item);
      (r.created ? created : updated).push(r.id);
    } catch (e) {
      return sendError(res, 400, (e as Error).message);
    }
  }
  sendJson(res, 200, { ok: true, created, updated });
});

route('POST', '/sync/movement', async (db, req, res) => {
  if (!requireSync(req, res)) return;
  const body = (await readJsonBody(req)) as { id?: unknown; library_url?: unknown; delta?: unknown; date?: unknown };
  const delta = typeof body?.delta === 'number' ? body.delta : NaN;
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!Number.isInteger(delta)) return sendError(res, 400, 'delta (int) é obrigatório.');
  if (!/^\d{2}\/\d{2}$/.test(date)) return sendError(res, 400, 'date deve ser "DD/MM".');
  const o = await findOfferByRef(db, {
    id: typeof body?.id === 'number' ? body.id : undefined,
    library_url: typeof body?.library_url === 'string' ? body.library_url : undefined
  });
  if (!o) return sendError(res, 404, 'Oferta não encontrada (informe id ou library_url).');
  const notes = upsertNoteLine(o.notes, MOVEMENT_LINE, movementLine(date, delta));
  const [updated] = await db
    .update(schema.offers)
    .set({ movementDelta: delta, movementDate: date, notes, updatedAt: new Date() })
    .where(eq(schema.offers.id, o.id))
    .returning();
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('POST', '/sync/priority', async (db, req, res) => {
  if (!requireSync(req, res)) return;
  const body = (await readJsonBody(req)) as { id?: unknown; library_url?: unknown; rank?: unknown; reason?: unknown };
  const rank = typeof body?.rank === 'number' ? body.rank : NaN;
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!Number.isInteger(rank) || rank < 1) return sendError(res, 400, 'rank (int >= 1) é obrigatório.');
  if (!reason) return sendError(res, 400, 'reason é obrigatório.');
  const o = await findOfferByRef(db, {
    id: typeof body?.id === 'number' ? body.id : undefined,
    library_url: typeof body?.library_url === 'string' ? body.library_url : undefined
  });
  if (!o) return sendError(res, 404, 'Oferta não encontrada (informe id ou library_url).');
  const notes = upsertNoteLine(o.notes, PRIORITY_LINE, priorityLine(rank, reason));
  const [updated] = await db
    .update(schema.offers)
    .set({ priorityRank: rank, priorityReason: reason, notes, updatedAt: new Date() })
    .where(eq(schema.offers.id, o.id))
    .returning();
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('POST', '/sync/image', async (db, req, res) => {
  if (!requireSync(req, res)) return;
  const body = (await readJsonBody(req)) as { id?: unknown; library_url?: unknown; imageBase64?: unknown; mimeType?: unknown };
  const o = await findOfferByRef(db, {
    id: typeof body?.id === 'number' ? body.id : undefined,
    library_url: typeof body?.library_url === 'string' ? body.library_url : undefined
  });
  if (!o) return sendError(res, 404, 'Oferta não encontrada (informe id ou library_url).');
  let img: { buffer: Buffer; mime: string };
  try {
    img = decodeImagePayload(body);
  } catch (e) {
    return sendError(res, 400, (e as Error).message);
  }
  const [updated] = await db
    .update(schema.offers)
    .set({ imageData: img.buffer, imageMime: img.mime, updatedAt: new Date() })
    .where(eq(schema.offers.id, o.id))
    .returning();
  sendJson(res, 200, { ok: true, offer: publicOffer(updated) });
});

route('POST', '/sync/import', async (db, req, res) => {
  if (!requireSync(req, res)) return;
  const body = (await readJsonBody(req)) as { offers?: unknown };
  const list = Array.isArray(body?.offers) ? body.offers : Array.isArray(body) ? body : null;
  if (!list) return sendError(res, 400, 'Envie { "offers": [...] } no formato do offers.json.');
  const created: number[] = [];
  const updated: number[] = [];
  for (const item of list) {
    try {
      const r = await upsertSyncOffer(db, item);
      (r.created ? created : updated).push(r.id);
    } catch (e) {
      return sendError(res, 400, (e as Error).message);
    }
  }
  // Reposiciona a sequência do serial para o maior id (import com ids explícitos).
  try {
    await db.execute(sql`SELECT setval(pg_get_serial_sequence('offers', 'id'), (SELECT MAX(id) FROM offers))`);
  } catch {
    // pg-mem não suporta pg_get_serial_sequence — ignorado em teste local.
  }
  sendJson(res, 200, { ok: true, created: created.length, updated: updated.length, created_ids: created, updated_ids: updated });
});

// ------------------------------------------------------------------ dispatch
export async function handleDashboardApi(req: ReqLike, res: ResLike): Promise<void> {
  const path = apiPath(req.url);
  const method = (req.method || 'GET').toUpperCase();
  try {
    const db = await getDb();
    for (const r of routes) {
      if (r.method !== method) continue;
      const params = matchPattern(r.pattern, path);
      if (params) {
        await r.handler(db, req, res, params);
        return;
      }
    }
    return sendError(res, 404, `Rota não encontrada: ${method} ${path}`);
  } catch (e) {
    console.error('[dashboard] erro na API:', e);
    // Nunca expor detalhe interno (ex.: a consulta SQL que falhou) na
    // resposta: o banner de erro da UI mostraria o SQL cru.
    return sendError(res, 500, 'Erro interno do servidor. Tente novamente.');
  }
}
