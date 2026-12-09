// Teste da API de sync + ações principais contra o servidor local (pg-mem).
// Uso: npm run build:client && npm run dev   (noutro terminal)
//      npm run test:sync
// O servidor local usa MUSE_SYNC_TOKEN=test-token-local por padrão.
export {};

const BASE = process.env.APP_URL || 'http://localhost:3000';
const TOKEN = process.env.MUSE_SYNC_TOKEN || 'test-token-local';

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    pass++;
    console.log(`  PASS ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function call(path: string, init?: RequestInit, token = true): Promise<{ status: number; data: any }> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${TOKEN}` } : {}), ...(init?.headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  console.log('[test:sync] base:', BASE);

  // 1. health sem token -> 401
  let r = await call('/api/sync/health', {}, false);
  check('health sem token -> 401', r.status === 401, `HTTP ${r.status}`);

  // 2. health com token -> {ok:true, offers:N}
  r = await call('/api/sync/health');
  check('health com token -> ok', r.status === 200 && r.data.ok === true && typeof r.data.offers === 'number', JSON.stringify(r.data));

  // 3. upsert de oferta de TESTE
  const testOffer = {
    title: 'TESTE Sync — Oferta de teste (apagar)',
    advertiser: 'Teste',
    country: 'BR',
    format: 'PDF',
    funnel: 'Pagina',
    price_text: 'R$ 10',
    price_value: 10,
    creatives_count: 20,
    days_active: 30,
    ad_start_date: '01/12/2026',
    keyword: 'teste-sync',
    language: 'pt-BR',
    library_url: 'https://www.facebook.com/ads/library/?id=9999999999999999',
    sales_url: 'https://exemplo-teste.invalid/pagina',
    notes: 'Oferta de TESTE da API de sync.',
    status: 'nova',
    is_favorite: false
  };
  r = await call('/api/sync/offers', { method: 'POST', body: JSON.stringify(testOffer) });
  check('sync/offers cria oferta de teste', r.status === 200 && r.data.created?.length === 1, JSON.stringify(r.data));
  const testId = r.data.created?.[0];

  // 4. upsert de novo (mesma library_url) -> updated
  r = await call('/api/sync/offers', { method: 'POST', body: JSON.stringify({ ...testOffer, creatives_count: 25 }) });
  check('sync/offers atualiza por library_url', r.status === 200 && r.data.updated?.length === 1, JSON.stringify(r.data));

  // 5. movement
  r = await call('/api/sync/movement', { method: 'POST', body: JSON.stringify({ id: testId, delta: 5, date: '08/12' }) });
  check(
    'sync/movement delta +5',
    r.status === 200 && r.data.offer?.movement_delta === 5 && r.data.offer?.notes?.includes('Movimento 08/12: ▲ +5 criativos'),
    JSON.stringify(r.data).slice(0, 300)
  );
  r = await call('/api/sync/movement', { method: 'POST', body: JSON.stringify({ id: testId, delta: -2, date: '09/12' }) });
  check(
    'sync/movement delta -2 reescreve linha',
    r.status === 200 && r.data.offer?.notes?.includes('Movimento 09/12: ▼ -2 criativos') && !r.data.offer?.notes?.includes('Movimento 08/12'),
    JSON.stringify(r.data).slice(0, 300)
  );

  // 6. priority
  r = await call('/api/sync/priority', { method: 'POST', body: JSON.stringify({ id: testId, rank: 1, reason: 'Teste de prioridade' }) });
  check(
    'sync/priority rank 1',
    r.status === 200 && r.data.offer?.priority_rank === 1 && r.data.offer?.notes?.includes('Prioridade modelagem: #1 — Teste de prioridade'),
    JSON.stringify(r.data).slice(0, 300)
  );

  // 7. image
  r = await call('/api/sync/image', { method: 'POST', body: JSON.stringify({ id: testId, imageBase64: PNG_1X1, mimeType: 'image/png' }) });
  check('sync/image grava bytes', r.status === 200 && r.data.offer?.has_image === true, JSON.stringify(r.data).slice(0, 200));
  const img = await fetch(`${BASE}/api/images/${testId}`);
  check('GET /api/images/:id serve a imagem', img.status === 200 && (img.headers.get('content-type') || '').includes('image/png'), `HTTP ${img.status}`);

  // 8. import em lote (2 ofertas de teste, uma nova + a de teste atualizada)
  r = await call('/api/sync/import', {
    method: 'POST',
    body: JSON.stringify({
      offers: [
        { ...testOffer, creatives_count: 30 },
        { ...testOffer, title: 'TESTE Sync — Segunda oferta', library_url: 'https://www.facebook.com/ads/library/?id=9999999999999998', sales_url: 'https://exemplo-teste.invalid/pagina-2' }
      ]
    })
  });
  check('sync/import lote (1 criada + 1 atualizada)', r.status === 200 && r.data.created === 1 && r.data.updated === 1, JSON.stringify(r.data));

  // 9. ações da UI: listOffers + stats + duplicata rejeitada
  r = await call('/api/offers?q=teste-sync&per_page=10', { method: 'GET' }, false);
  check('listOffers busca por palavra-chave', r.status === 200 && r.data.total === 2, JSON.stringify(r.data).slice(0, 200));
  r = await call('/api/stats', { method: 'GET' }, false);
  check('getStats responde', r.status === 200 && typeof r.data.total === 'number', JSON.stringify(r.data).slice(0, 200));
  r = await call('/api/offers', { method: 'POST', body: JSON.stringify(testOffer) }, false);
  check('createOffer rejeita duplicata por library_url (409)', r.status === 409, `HTTP ${r.status} ${JSON.stringify(r.data)}`);

  // 9b. ordenação por menor preço (regressão: `asc(sql`… NULLS LAST`)`
  // gerava `price_value NULLS LAST asc`, SQL inválido, e o banner de erro
  // expunha a consulta). Cria ofertas com preços 30 / sem preço / 5 e
  // confere a ordem crescente com nulos no fim.
  const priceOffers = [
    { ...testOffer, title: 'TESTE Sync — Preço 30', price_text: 'R$ 30', price_value: 30, library_url: 'https://www.facebook.com/ads/library/?id=9999999999999997', sales_url: 'https://exemplo-teste.invalid/pagina-3' },
    { ...testOffer, title: 'TESTE Sync — Sem preço', price_text: '', price_value: null, library_url: 'https://www.facebook.com/ads/library/?id=9999999999999996', sales_url: 'https://exemplo-teste.invalid/pagina-4' },
    { ...testOffer, title: 'TESTE Sync — Preço 5', price_text: 'R$ 5', price_value: 5, library_url: 'https://www.facebook.com/ads/library/?id=9999999999999995', sales_url: 'https://exemplo-teste.invalid/pagina-5' }
  ];
  for (const o of priceOffers) await call('/api/sync/offers', { method: 'POST', body: JSON.stringify(o) });
  r = await call('/api/offers?q=teste-sync&sort=price&per_page=10', { method: 'GET' }, false);
  const priceVals = (r.data.offers ?? []).map((o: any) => o.price_value);
  const priceNums = priceVals.filter((v: any) => v != null);
  check(
    'sort=price ordena crescente com nulos no fim',
    r.status === 200 &&
      priceNums.length >= 3 &&
      priceNums.every((v: number, i: number) => i === 0 || v >= priceNums[i - 1]) &&
      priceVals.slice(priceNums.length).every((v: any) => v === null),
    JSON.stringify(priceVals)
  );

  // 10. limpeza: apaga as ofertas de teste
  const list = await call('/api/offers?q=teste-sync&per_page=10', { method: 'GET' }, false);
  for (const o of list.data.offers ?? []) {
    await call(`/api/offers/${o.id}`, { method: 'DELETE' }, false);
  }
  const after = await call('/api/offers?q=teste-sync&per_page=10', { method: 'GET' }, false);
  check('limpeza: ofertas de teste apagadas', after.data.total === 0, JSON.stringify(after.data));

  console.log(`[test:sync] ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

await main();
