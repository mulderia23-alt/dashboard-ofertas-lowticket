# Dashboard de Ofertas Lowticket — Standalone

Réplica standalone do **Dashboard de Ofertas Lowticket** (artefato Muse `dashboard-de-ofertas-lowticket`), pronta para GitHub + Vercel, com banco Postgres (Neon) e **API de sync** para o Muse subir ofertas novas, atualizações das 05h, status e imagens automaticamente.

O que o app faz (igual ao artefato):

- **Aba Ofertas** — lista vertical ranqueada (ranking de mineração: criativos desc, dias desc, id desc), com imagem da 1ª dobra 16:9, selo QUENTE (50+ criativos), aviso "Fora do critério", busca (título, anunciante, palavra-chave, notas), filtros por status / país / formato / funil, ordenação, favoritar, editar (modal), excluir (dois cliques) e botões de captura/envio/troca/remoção da imagem.
- **Aba Movimento** — Em crescimento / Em queda / Estáveis a partir da conferência das 05h; sem registro, mostra empty state honesto.
- **Aba Prioridade para modelar** — ranking #1–#10 da revisão de potencial, com motivo.
- Estatísticas: total, mineradas hoje, média de criativos, p/ modelar, contagem por país e por formato, "N de N com imagem · M sem imagem" e botão "Capturar 1ª dobra das N sem imagem".
- Sem login na UI (igual ao artefato). Fonte Archivo embutida localmente (`public/fonts/archivo.woff2`) — não depende do Google Fonts.

Stack (mesmo do `venda-ativa-standalone`): Vite + React 18, Vercel Serverless Functions em `api/`, Postgres Neon via Drizzle, Zod, `pg-mem` para dev/teste local.

## 1. Deploy manual na Vercel

O repositório é **`mulderia23-alt/dashboard-ofertas-lowticket`** (o parent cria o repo e faz o push; nada aqui faz deploy sozinho).

1. **Importar o repo na Vercel**: [vercel.com/new](https://vercel.com/new) → *Import Git Repository* → `mulderia23-alt/dashboard-ofertas-lowticket` → Framework Preset **Vite** (detectado automaticamente) → **Deploy** (o primeiro deploy pode falhar por falta das envs — é esperado; continue).
2. **Criar o banco Neon**: no mesmo fluxo da Vercel (*Storage* → *Create Database* → Neon Postgres) ou separado em [neon.tech](https://neon.tech). Copie a **connection string** (formato `postgres://usuario:senha@ep-xxx.us-east-2.aws.neon.tech/neondb?sslmode=require`).
3. **Variáveis de ambiente** (Vercel → Project → Settings → Environment Variables, marcando **Production**):
   - `DATABASE_URL` — connection string do Neon.
   - `MUSE_SYNC_TOKEN` — segredo da API de sync. Gere um token longo aleatório:
     ```bash
     openssl rand -hex 32
     ```
     Guarde-o fora do repo (nunca commite, nunca cole no chat). O Muse usa o mesmo valor para chamar `/api/sync/*`.
     > Rotação: ao trocar o valor, faça um novo deploy (Redeploy ou um push no GitHub) — o deployment em execução só passa a aceitar o token novo depois dele.
4. **Redeploy**: Vercel → Deployments → ⋯ no último deploy → *Redeploy*.

## 2. Depois do deploy: migrações + carga inicial

```bash
# 1) Clonar o repo e instalar (uma vez, na sua máquina)
git clone https://github.com/mulderia23-alt/dashboard-ofertas-lowticket.git
cd dashboard-ofertas-lowticket
npm install

# 2) Migrações (cria a tabela offers no Neon)
DATABASE_URL="postgres://..." npm run db:migrate

# 3) Carga inicial das 86 ofertas + imagens com bytes no repo
APP_URL="https://<seu-app>.vercel.app" MUSE_SYNC_TOKEN="<mesmo token da Vercel>" npm run import:offers
# Saída esperada: [import] 86 ofertas, 42 com imagem, 44 sem imagem.
#                 [import] HTTP 200 {"ok":true,"created":86,"updated":0,...}
```

Para conferir depois: `GET https://<seu-app>.vercel.app/api/stats` (sem login) deve mostrar `total: 86`, `with_image: 42`, `without_image: 44`.

Desenvolvimento local (sem Neon, sem deploy):

```bash
npm run build:client && npm run dev   # http://localhost:3000, banco pg-mem
npm run test:sync                      # testes da API de sync (14 checagens)
```

## 3. API de sync com o Muse

Base: `https://<seu-app>.vercel.app/api/sync`. **Todas** exigem o header:

```
Authorization: Bearer <MUSE_SYNC_TOKEN>
```

Sem token → `401`; sem `MUSE_SYNC_TOKEN` configurado no servidor → `503`. O `MUSE_SYNC_TOKEN` nunca vai no repo nem no chat.

### GET /api/sync/health

```bash
curl -s https://<app>.vercel.app/api/sync/health \
  -H "Authorization: Bearer $MUSE_SYNC_TOKEN"
# {"ok":true,"offers":86}
```

### POST /api/sync/offers — upsert por `library_url` (fallback `sales_url`)

Aceita um objeto ou um array. Cria ou atualiza **todos** os campos. Campos no formato do `offers.json` (snake_case); `imageBase64` + `mimeType` opcionais anexam a imagem.

```bash
curl -s -X POST https://<app>.vercel.app/api/sync/offers \
  -H "Authorization: Bearer $MUSE_SYNC_TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Manual Ilustrado para Alívio da Dor com Massagem","advertiser":"Exemplo","country":"BR","format":"PDF","funnel":"Pagina","price_text":"R$ 27","price_value":27,"creatives_count":67,"days_active":46,"ad_start_date":"23/10/2026","keyword":"massagem","language":"pt-BR","library_url":"https://www.facebook.com/ads/library/?id=1111111111111111","sales_url":"https://exemplo.com/pagina","notes":"","status":"modelar","is_favorite":false}'
# {"ok":true,"created":[87],"updated":[]}
```

### POST /api/sync/movement — variação de criativos da conferência das 05h

```bash
curl -s -X POST https://<app>.vercel.app/api/sync/movement \
  -H "Authorization: Bearer $MUSE_SYNC_TOKEN" -H "Content-Type: application/json" \
  -d '{"library_url":"https://www.facebook.com/ads/library/?id=1111111111111111","delta":5,"date":"08/12"}'
# Atualiza movement_delta/movement_date E reescreve no notes a linha:
#   "Movimento 08/12: ▲ +5 criativos"   (▼ -N quando negativo, "— estável" quando 0)
# Aceita "id" no lugar de "library_url".
```

### POST /api/sync/priority — posição na revisão de potencial

```bash
curl -s -X POST https://<app>.vercel.app/api/sync/priority \
  -H "Authorization: Bearer $MUSE_SYNC_TOKEN" -H "Content-Type: application/json" \
  -d '{"library_url":"https://www.facebook.com/ads/library/?id=1111111111111111","rank":1,"reason":"Dor crônica atinge 21,6% dos adultos; R$27, 67 criativos."}'
# Atualiza priority_rank/priority_reason E a linha no notes:
#   "Prioridade modelagem: #1 — Dor crônica atinge 21,6% dos adultos; R$27, 67 criativos."
# Aceita "id" no lugar de "library_url".
```

### POST /api/sync/image — envia a imagem da 1ª dobra

```bash
B64=$(base64 -w0 primeira-dobra.png)
curl -s -X POST https://<app>.vercel.app/api/sync/image \
  -H "Authorization: Bearer $MUSE_SYNC_TOKEN" -H "Content-Type: application/json" \
  -d "{\"library_url\":\"https://www.facebook.com/ads/library/?id=1111111111111111\",\"imageBase64\":\"$B64\",\"mimeType\":\"image/png\"}"
# Grava os bytes em image_data/image_mime (máx. 10 MB). Aceita "id" no lugar de "library_url".
```

### POST /api/sync/import — carga em lote (mesmo formato do `offers.json`)

```bash
curl -s -X POST https://<app>.vercel.app/api/sync/import \
  -H "Authorization: Bearer $MUSE_SYNC_TOKEN" -H "Content-Type: application/json" \
  -d '{"offers":[{...oferta 1...},{...oferta 2...}]}'
# {"ok":true,"created":86,"updated":0,"created_ids":[...],"updated_ids":[...]}
# O script scripts/import-offers.ts faz exatamente isso a partir de data/offers.json.
```

## 4. API pública da UI (sem login)

| Método | Rota | O quê |
|---|---|---|
| GET | `/api/offers?q=&status=&country=&format=&funnel=&favorites=1&sort=ranking\|recent\|creatives\|days\|price&page=&per_page=` | Lista com busca/filtros/ordenação/paginação |
| GET | `/api/stats` | total, hoje, média de criativos, p/ modelar, por país/formato, com/sem imagem |
| GET | `/api/images/:id` | Bytes da 1ª dobra com o content-type correto |
| POST | `/api/offers` | Criar (título + 2 links obrigatórios; rejeita duplicata por `library_url` ou `sales_url` com 409) |
| PATCH | `/api/offers/:id` | Editar |
| PATCH | `/api/offers/:id/status` | `{status}` |
| PATCH | `/api/offers/:id/favorite` | Alterna favorito |
| DELETE | `/api/offers/:id` | Excluir |
| POST | `/api/offers/:id/image` | `{imageBase64, mimeType}` — upload |
| DELETE | `/api/offers/:id/image` | Remover imagem |
| POST | `/api/offers/:id/image-from-url` | `{url}` — baixa a imagem de uma URL |
| POST | `/api/offers/:id/capture-first-fold` | Tenta og:image/twitter:image da página de venda |
| POST | `/api/offers/capture-missing-first-folds` | Só og:image, em lotes de 4, para as sem imagem |

## 5. Situação das imagens da 1ª dobra

Os `image_url` do `offers.json` (`./blobs/...`) são internos do artefato e **não são baixáveis** — os bytes não existiam fora dele. Por isso:

- **42 com bytes no repo** (`data/seed-images/`): 5 PNGs locais copiados de `workspace/first-folds/` (ids **67, 70, 72, 73, 78**) + **37 recuperadas por og:image/twitter:image** da página de venda (`scripts/fetch-first-folds.ts`, relatório em `data/seed-images/report.json`).
- **44 sem imagem** (ids: 3, 4, 5, 6, 8, 10, 11, 12, 13, 14, 18, 19, 20, 21, 22, 24, 25, 27, 30, 32, 33, 35, 43, 44, 48, 52, 53, 54, 57, 58, 59, 60, 61, 62, 63, 64, 76, 79, 80, 81, 83, 84, 86). Motivos: 40 páginas sem `og:image`/`twitter:image`, 3 timeouts (15s: ids 44, 48, 54) e 1 falha de rede (id 22). Nenhuma imagem foi inventada e nenhum stock foi usado.
- Como completar: enviar depois por `POST /api/sync/image`, pelo botão **Capturar da página** / **Enviar imagem** no card, ou rodar `npm run fetch:first-folds` novamente (ele pula as que já têm arquivo).

## 6. Diferenças conscientes em relação ao artefato

- **Colunas dedicadas** `movement_delta` / `movement_date` e `priority_rank` / `priority_reason` — as abas Movimento e Prioridade leem delas, não de regex sobre `notes`. Toda escrita (UI e sync) mantém também a linha no formato original dentro de `notes` (`Movimento DD/MM: ▲ +N criativos`, `Prioridade modelagem: #N — motivo`), para compatibilidade com os workers do Muse. Na importação, as linhas existentes no `notes` são parseadas e populam as colunas.
- **Fonte embutida localmente** (Archivo variável em `public/fonts/archivo.woff2`); o artefato dependia do Google Fonts, que falhou nas capturas.
- **Captura sem print por agente**: no standalone não há agente para tirar print da página — `captureFirstFold` / `captureAllMissingFirstFolds` tentam só `og:image`/`twitter:image` da página de venda (fetch com UA de iPhone, timeout 15s, máx. 10 MB). Quando falha, a oferta fica marcada como falha de captura com a mensagem do motivo, e o estado "sem imagem" com botão de captura é honesto.
- **Sem login na UI** (igual ao artefato); só a API `/api/sync/*` é protegida por token.
- **Imagens no banco** (`image_data` bytea + `image_mime`), servidas por `GET /api/images/:id` — o artefato usava blobs internos do Muse.
- **Overflow em 390px**: as abas rolam horizontalmente (`overflow-x: auto`) e os chips/estatísticas quebram em grade de 2 colunas — o artefato registrou 4px de overflow no botão das abas; aqui não há overflow horizontal.
- Resposta pública da API em **snake_case** (mesmo formato do `offers.json`).

## 7. Estrutura

```
dashboard-ofertas-lowticket/
├── api/index.ts                  # handler fino da Vercel -> server/routes.ts
├── server/
│   ├── db/client.ts              # Neon (DATABASE_URL) ou pg-mem (USE_PG_MEM=1)
│   ├── db/schema.ts              # tabela offers (Drizzle)
│   ├── lib/http.ts               # ReqLike/ResLike, sendJson, apiPath
│   ├── lib/notes.ts              # linhas "Movimento …" / "Prioridade modelagem: …" no notes
│   └── routes.ts                 # 12 ações da UI + 6 endpoints /sync/*
├── src/                          # React: App.tsx (3 abas), styles.css, main.tsx
├── public/fonts/archivo.woff2    # fonte embutida
├── data/
│   ├── offers.json               # 86 ofertas (cópia da exportação do artefato)
│   └── seed-images/              # 42 imagens com bytes + report.json
├── drizzle/0000_chubby_exodus.sql# migração inicial
├── scripts/
│   ├── migrate.ts                # npm run db:migrate
│   ├── serve.ts                  # npm run dev (pg-mem, :3000)
│   ├── fetch-first-folds.ts      # npm run fetch:first-folds (og:image)
│   └── import-offers.ts          # npm run import:offers (carga inicial)
├── tests/test-sync.ts            # npm run test:sync (14 checagens)
├── drizzle.config.ts  vercel.json  vite.config.ts  tsconfig*.json
├── .env.example  README.md  package.json
└── dist/                         # build do cliente (gerado)
```

## 8. Scripts

| Comando | O quê |
|---|---|
| `npm run dev` | Servidor local :3000 com pg-mem (rode `build:client` antes) |
| `npm run build` / `npm run build:client` | Build do cliente (+ typecheck do servidor) |
| `npm run typecheck` | `tsc` cliente + servidor |
| `npm run db:generate` / `npm run db:migrate` | Gerar / aplicar migrações Drizzle |
| `npm run fetch:first-folds` | Recupera 1ªs dobras por og:image para `data/seed-images/` |
| `npm run import:offers` | Carga inicial via `POST /api/sync/import` (precisa de `APP_URL` + `MUSE_SYNC_TOKEN`) |
| `npm run test:sync` | Testes da API de sync contra o servidor local |
