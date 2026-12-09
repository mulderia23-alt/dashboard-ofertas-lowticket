import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Offer = {
  id: number;
  title: string;
  advertiser: string;
  country: string;
  format: string;
  funnel: string;
  price_text: string;
  price_value: number | null;
  creatives_count: number;
  days_active: number;
  ad_start_date: string;
  keyword: string;
  language: string;
  library_url: string;
  sales_url: string;
  notes: string;
  status: string;
  is_favorite: boolean;
  image_blob_key: string;
  movement_delta: number | null;
  movement_date: string | null;
  priority_rank: number | null;
  priority_reason: string | null;
  created_at: string;
  updated_at: string;
  has_image: boolean;
  image_url: string | null;
};

type Stats = {
  total: number;
  today: number;
  avg_creatives: number;
  to_model: number;
  by_country: Record<string, number>;
  by_format: Record<string, number>;
  with_image: number;
  without_image: number;
};

const STATUSES = ['nova', 'analisando', 'modelar', 'modelada', 'descartada'] as const;
const STATUS_LABEL: Record<string, string> = {
  nova: 'Nova',
  analisando: 'Analisando',
  modelar: 'Modelar',
  modelada: 'Modelada',
  descartada: 'Descartada'
};
const COUNTRIES = ['BR', 'MX', 'US', 'IT', 'PT'];
const FORMATS = ['PDF', 'Mapa visual', 'Atlas', 'Info-app', 'Aplicativo'];
const FUNNELS = ['Pagina', 'VSL', 'TSL', 'Quiz'];
const FUNNEL_LABEL: Record<string, string> = { Pagina: 'Página', VSL: 'VSL', TSL: 'TSL', Quiz: 'Quiz' };

// Critério real do filtro de mineração: anúncio ativo há 20+ dias e
// 15–90 criativos por produto.
const OUT_MIN_DAYS = 20;
const OUT_MIN_CREATIVES = 15;
const OUT_MAX_CREATIVES = 90;

async function api(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) }, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

/** Normaliza datas para dd/mm/aaaa: ISO (aaaa-mm-dd) vira BR; BR passa direto. */
function formatDate(s: string): string {
  if (!s) return s;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.trim());
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return s.trim();
}

/** Movimento efetivo: coluna dedicada, ou a linha "Movimento DD/MM" do notes. */
function effMovement(o: Offer): { delta: number; date: string } | null {
  if (o.movement_delta != null) return { delta: o.movement_delta, date: o.movement_date ?? '' };
  const m = /^Movimento (\d{2}\/\d{2}): (.*)$/m.exec(o.notes || '');
  if (!m) return null;
  const body = m[2];
  if (body.includes('estável')) return { delta: 0, date: m[1] };
  const d = /([+-]?\d+)/.exec(body.replace('▲', '').replace('▼', ''));
  if (!d) return null;
  const delta = parseInt(d[1], 10);
  return { delta: body.includes('▼') ? -Math.abs(delta) : Math.abs(delta), date: m[1] };
}

/** Prioridade efetiva: coluna dedicada, ou a linha "Prioridade modelagem: #N" do notes. */
function effPriority(o: Offer): { rank: number; reason: string } | null {
  if (o.priority_rank != null) return { rank: o.priority_rank, reason: o.priority_reason ?? '' };
  const m = /^Prioridade modelagem: #(\d+) — (.*)$/m.exec(o.notes || '');
  if (!m) return null;
  return { rank: parseInt(m[1], 10), reason: m[2].trim() };
}

const emptyForm = {
  title: '',
  advertiser: '',
  keyword: '',
  country: 'BR',
  format: 'PDF',
  funnel: 'Pagina',
  price_text: '',
  price_value: '',
  creatives_count: '',
  days_active: '',
  ad_start_date: '',
  language: '',
  library_url: '',
  sales_url: '',
  notes: ''
};

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [tab, setTab] = useState<'offers' | 'movement' | 'priority'>('offers');
  const [offers, setOffers] = useState<Offer[]>([]);
  const [allOffers, setAllOffers] = useState<Offer[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [countryFilter, setCountryFilter] = useState('');
  const [formatFilter, setFormatFilter] = useState('');
  const [funnelFilter, setFunnelFilter] = useState('');
  const [sort, setSort] = useState('ranking');
  const [modal, setModal] = useState<{ offer: Offer | null } | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState('');
  const [formImage, setFormImage] = useState<{ base64: string; mime: string; preview: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [capturingAll, setCapturingAll] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileTargetRef = useRef<number | 'new' | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);

  // Busca com debounce: o campo atualiza na hora, a requisição espera 400 ms.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 400);
    return () => clearTimeout(t);
  }, [q]);

  /** Lista filtrada da aba Ofertas. Mantém a lista antiga visível enquanto
   *  atualiza (sem "Carregando ofertas…" apagando tudo) e cancela a
   *  requisição anterior para a resposta lenta não sobrescrever a nova. */
  const loadList = useCallback(async () => {
    const seq = ++listSeqRef.current;
    listAbortRef.current?.abort();
    const ctrl = new AbortController();
    listAbortRef.current = ctrl;
    const firstLoad = listSeqRef.current === 1;
    if (firstLoad) setLoading(true);
    else setRefreshing(true);
    setError('');
    try {
      const params = new URLSearchParams({ per_page: '200', sort });
      if (debouncedQ.trim()) params.set('q', debouncedQ.trim());
      if (statusFilter === '__fav') params.set('favorites', '1');
      else if (statusFilter) params.set('status', statusFilter);
      if (countryFilter) params.set('country', countryFilter);
      if (formatFilter) params.set('format', formatFilter);
      if (funnelFilter) params.set('funnel', funnelFilter);
      const list = await api(`/api/offers?${params}`, { signal: ctrl.signal });
      if (seq !== listSeqRef.current) return; // resposta de busca antiga: descarta
      setOffers(list.offers);
      setTotal(list.total);
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      if (seq === listSeqRef.current) setError((e as Error).message);
    } finally {
      if (seq === listSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [debouncedQ, statusFilter, countryFilter, formatFilter, funnelFilter, sort]);

  /** Estatísticas + lista SEM filtros (abas Movimento e Prioridade e o
   *  contador da aba de prioridade não dependem dos filtros da aba Ofertas).
   *  Só roda na abertura e depois de mutações — não a cada tecla digitada. */
  const loadMeta = useCallback(async () => {
    try {
      const [all, st] = await Promise.all([api('/api/offers?per_page=200&sort=ranking'), api('/api/stats')]);
      setAllOffers(all.offers);
      setStats(st);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  /** Recarrega lista filtrada + dados sem filtro (após criar/editar/excluir). */
  const refreshAll = useCallback(() => {
    loadList();
    loadMeta();
  }, [loadList, loadMeta]);

  const hasActiveFilters = Boolean(
    q.trim() || statusFilter || countryFilter || formatFilter || funnelFilter || sort !== 'ranking'
  );

  function clearFilters() {
    setQ('');
    setDebouncedQ('');
    setStatusFilter('');
    setCountryFilter('');
    setFormatFilter('');
    setFunnelFilter('');
    setSort('ranking');
  }

  const movement = useMemo(() => {
    const withMov = allOffers
      .map((o) => ({ o, m: effMovement(o) }))
      .filter((x): x is { o: Offer; m: { delta: number; date: string } } => x.m !== null);
    return {
      up: withMov.filter((x) => x.m.delta > 0).sort((a, b) => b.m.delta - a.m.delta),
      down: withMov.filter((x) => x.m.delta < 0).sort((a, b) => a.m.delta - b.m.delta),
      stable: withMov.filter((x) => x.m.delta === 0).sort((a, b) => b.o.creatives_count - a.o.creatives_count)
    };
  }, [allOffers]);

  const priority = useMemo(
    () =>
      allOffers
        .map((o) => ({ o, p: effPriority(o) }))
        .filter((x): x is { o: Offer; p: { rank: number; reason: string } } => x.p !== null)
        // Ordena pelo RANK de prioridade (#1–#10), nunca por criativos.
        .sort((a, b) => a.p.rank - b.p.rank || b.o.creatives_count - a.o.creatives_count),
    [allOffers]
  );

  function flash(msg: string) {
    setNotice(msg);
    setTimeout(() => setNotice(''), 5000);
  }

  async function setStatus(o: Offer, status: string) {
    try {
      await api(`/api/offers/${o.id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
      refreshAll();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function toggleFavorite(o: Offer) {
    try {
      await api(`/api/offers/${o.id}/favorite`, { method: 'PATCH' });
      refreshAll();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function deleteOffer(o: Offer) {
    if (confirmDeleteId !== o.id) {
      setConfirmDeleteId(o.id);
      setTimeout(() => setConfirmDeleteId((c) => (c === o.id ? null : c)), 4000);
      return;
    }
    setConfirmDeleteId(null);
    try {
      await api(`/api/offers/${o.id}`, { method: 'DELETE' });
      flash(`Oferta #${o.id} excluída.`);
      refreshAll();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function captureOne(o: Offer) {
    setBusyId(o.id);
    try {
      const r = await api(`/api/offers/${o.id}/capture-first-fold`, { method: 'POST' });
      if (r.ok) {
        flash(`1ª dobra capturada para #${o.id}.`);
        refreshAll();
      } else {
        setError(r.error || 'Falha de captura.');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function removeImage(o: Offer) {
    try {
      await api(`/api/offers/${o.id}/image`, { method: 'DELETE' });
      refreshAll();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function captureAllMissing() {
    setCapturingAll(true);
    try {
      const r = await api('/api/offers/capture-missing-first-folds', { method: 'POST' });
      flash(`Captura em lote: ${r.captured?.length ?? 0} capturadas, ${r.failed?.length ?? 0} falharam (og:image).`);
      refreshAll();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCapturingAll(false);
    }
  }

  function onPickImage(target: number | 'new') {
    fileTargetRef.current = target;
    fileRef.current?.click();
  }

  async function onFileChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Envie um arquivo de imagem.');
      return;
    }
    const base64 = await fileToBase64(file);
    const target = fileTargetRef.current;
    if (target === 'new') {
      setFormImage({ base64, mime: file.type, preview: `data:${file.type};base64,${base64}` });
    } else if (typeof target === 'number') {
      setBusyId(target);
      try {
        await api(`/api/offers/${target}/image`, {
          method: 'POST',
          body: JSON.stringify({ imageBase64: base64, mimeType: file.type })
        });
        flash('Imagem da 1ª dobra atualizada.');
        refreshAll();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusyId(null);
      }
    }
  }

  function openModal(offer: Offer | null) {
    setFormError('');
    setFormImage(null);
    if (offer) {
      setForm({
        title: offer.title,
        advertiser: offer.advertiser,
        keyword: offer.keyword,
        country: offer.country,
        format: offer.format,
        funnel: offer.funnel,
        price_text: offer.price_text,
        // Preço sempre com 2 casas (nunca o artefato float 19.899999…).
        price_value: offer.price_value != null ? offer.price_value.toFixed(2) : '',
        creatives_count: String(offer.creatives_count),
        days_active: String(offer.days_active),
        ad_start_date: offer.ad_start_date,
        language: offer.language,
        library_url: offer.library_url,
        sales_url: offer.sales_url,
        notes: offer.notes
      });
    } else {
      setForm(emptyForm);
    }
    setModal({ offer });
  }

  function isUrl(s: string) {
    try {
      const u = new URL(s);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  async function submitForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) return setFormError('Título é obrigatório.');
    if (!isUrl(form.library_url)) return setFormError('Link da Biblioteca inválido.');
    if (!isUrl(form.sales_url)) return setFormError('Link da página/VSL/TSL/quiz inválido.');
    const priceRaw = form.price_value.trim();
    if (priceRaw && Number.isNaN(Number(priceRaw))) return setFormError('Preço (número) inválido — use só números, ex.: 19.90.');
    const payload: Record<string, unknown> = {
      title: form.title.trim(),
      advertiser: form.advertiser.trim(),
      keyword: form.keyword.trim(),
      country: form.country,
      format: form.format,
      funnel: form.funnel,
      price_text: form.price_text.trim(),
      price_value: priceRaw ? Number(priceRaw) : null,
      creatives_count: Number(form.creatives_count) || 0,
      days_active: Number(form.days_active) || 0,
      ad_start_date: form.ad_start_date.trim(),
      language: form.language.trim(),
      library_url: form.library_url.trim(),
      sales_url: form.sales_url.trim(),
      notes: form.notes
    };
    if (formImage) {
      payload.imageBase64 = formImage.base64;
      payload.mimeType = formImage.mime;
    }
    try {
      if (modal?.offer) {
        await api(`/api/offers/${modal.offer.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        flash('Oferta atualizada.');
      } else {
        await api('/api/offers', { method: 'POST', body: JSON.stringify(payload) });
        flash('Nova oferta minerada registrada.');
      }
      setModal(null);
      refreshAll();
    } catch (err) {
      setFormError((err as Error).message);
    }
  }

  const outOfCriteria = (o: Offer) =>
    o.days_active < OUT_MIN_DAYS || o.creatives_count < OUT_MIN_CREATIVES || o.creatives_count > OUT_MAX_CREATIVES;

  const movementTotal = movement.up.length + movement.down.length + movement.stable.length;

  return (
    <div className="app" data-theme={theme}>
      <div className="page">
        <header className="brand">
          <div>
            <h1>Ofertas Lowticket</h1>
            <p className="muted">Mineração da Biblioteca de Anúncios — ofertas validadas, ranqueadas e prontas para modelar.</p>
          </div>
          <button className="btn-green new-offer-btn" onClick={() => openModal(null)}>
            + Nova oferta
          </button>
        </header>

        <div className="topbar">
          <div className="tabs" role="tablist">
            <button className={tab === 'offers' ? 'tab active' : 'tab'} onClick={() => setTab('offers')}>
              Ofertas <span className="count">{stats?.total ?? total}</span>
            </button>
            <button className={tab === 'movement' ? 'tab active' : 'tab'} onClick={() => setTab('movement')}>
              Movimento
              {movement.down.length > 0 && <span className="dot-red" title="Há ofertas em queda" />}
            </button>
            <button className={tab === 'priority' ? 'tab active' : 'tab'} onClick={() => setTab('priority')}>
              Prioridade para modelar <span className="count" title="Total de ofertas com prioridade — não muda com os filtros da aba Ofertas">{priority.length}</span>
            </button>
          </div>
          <button className="theme-btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} title="Alternar tema">
            {theme === 'light' ? '🌙 Escuro' : '☀️ Claro'}
          </button>
        </div>

        {notice && <div className="notice">{notice}</div>}
        {error && (
          <div className="error">
            {error} <button onClick={() => setError('')}>✕</button>
          </div>
        )}

        {tab === 'offers' && (
          <>
            {stats && (
              <section className="stats">
                <div className="stat">
                  <span className="stat-label">Total de ofertas</span>
                  <span className="stat-value">{stats.total}</span>
                </div>
                <div className="stat">
                  <span className="stat-label">Mineradas hoje</span>
                  <span className="stat-value">{stats.today}</span>
                </div>
                <div className="stat">
                  <span className="stat-label">Média de criativos</span>
                  <span className="stat-value">{stats.avg_creatives}</span>
                </div>
                <div className="stat stat-modelar">
                  <span className="stat-label">P/ modelar</span>
                  <span className="stat-value">{stats.to_model}</span>
                </div>
                <div className="stat-line">
                  <span>
                    Por país:{' '}
                    {Object.entries(stats.by_country)
                      .map(([c, n]) => `${c} ${n}`)
                      .join(' · ')}
                  </span>
                  <span>
                    Por formato:{' '}
                    {Object.entries(stats.by_format)
                      .map(([f, n]) => `${f} ${n}`)
                      .join(' · ')}
                  </span>
                  <span>
                    {stats.with_image} de {stats.total} com imagem · {stats.without_image} sem imagem
                  </span>
                  {stats.without_image > 0 && (
                    <button className="btn-green" disabled={capturingAll} onClick={captureAllMissing}>
                      {capturingAll ? 'Capturando…' : `Capturar 1ª dobra das ${stats.without_image} sem imagem`}
                    </button>
                  )}
                </div>
              </section>
            )}

            <section className="filters">
              <div className="filters-head">
                <h2>Filtros</h2>
                {hasActiveFilters && (
                  <button className="btn-text" onClick={clearFilters}>
                    Limpar filtros
                  </button>
                )}
              </div>
              <input
                className="search"
                type="search"
                placeholder="Buscar por título, anunciante, palavra-chave ou notas…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <div className="chips">
                <button className={!statusFilter ? 'chip active' : 'chip'} onClick={() => setStatusFilter('')}>
                  Todas
                </button>
                {STATUSES.map((s) => (
                  <button key={s} className={statusFilter === s ? 'chip active' : 'chip'} onClick={() => setStatusFilter(s)}>
                    {STATUS_LABEL[s]}
                  </button>
                ))}
                <button className={statusFilter === '__fav' ? 'chip active' : 'chip'} onClick={() => setStatusFilter('__fav')}>
                  ★ Favoritas
                </button>
              </div>
              <div className="chips">
                <button className={!countryFilter ? 'chip active' : 'chip'} onClick={() => setCountryFilter('')}>
                  Todos
                </button>
                {COUNTRIES.map((c) => (
                  <button key={c} className={countryFilter === c ? 'chip active' : 'chip'} onClick={() => setCountryFilter(c)}>
                    {c}
                  </button>
                ))}
              </div>
              <div className="selects">
                <label>
                  Formato
                  <select value={formatFilter} onChange={(e) => setFormatFilter(e.target.value)}>
                    <option value="">Todos</option>
                    {FORMATS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Funil
                  <select value={funnelFilter} onChange={(e) => setFunnelFilter(e.target.value)}>
                    <option value="">Todos</option>
                    {FUNNELS.map((f) => (
                      <option key={f} value={f}>
                        {FUNNEL_LABEL[f]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Ordenar
                  <select value={sort} onChange={(e) => setSort(e.target.value)}>
                    <option value="ranking">Ranking de mineração</option>
                    <option value="recent">Mais recentes</option>
                    <option value="creatives">Mais criativos</option>
                    <option value="days">Mais dias ativo</option>
                    <option value="price">Menor preço</option>
                  </select>
                </label>
              </div>
            </section>

            {loading && offers.length === 0 ? (
              <section className="list" aria-label="Carregando ofertas">
                {Array.from({ length: 6 }).map((_, i) => (
                  <article key={i} className="card skeleton-card" aria-hidden="true">
                    <div className="skeleton skeleton-img" />
                    <div className="card-body">
                      <div className="skeleton skeleton-line" />
                      <div className="skeleton skeleton-line short" />
                      <div className="skeleton skeleton-line" />
                    </div>
                  </article>
                ))}
              </section>
            ) : offers.length === 0 ? (
              <div className="empty">
                <p>Nenhuma oferta encontrada com esses filtros.</p>
                {hasActiveFilters && (
                  <button className="btn-green" onClick={clearFilters}>
                    Limpar filtros
                  </button>
                )}
              </div>
            ) : (
              <section className="list">
                {offers.map((o, i) => (
                  <article key={o.id} className={o.status === 'descartada' ? 'card discarded' : 'card'}>
                    {o.has_image && o.image_url ? (
                      <a href={o.sales_url} target="_blank" rel="noreferrer" className="fold" title="Toque para abrir a página">
                        <div className="rank">#{i + 1}</div>
                        <img src={o.image_url} alt={`1ª dobra — ${o.title}`} loading="lazy" />
                        <span className="fold-badge">1ª DOBRA</span>
                        <span className="fold-hint">Toque para abrir a página</span>
                      </a>
                    ) : (
                      <div className="fold no-image">
                        <span className="noimg-rank">#{i + 1}</span>
                        <span className="noimg-text">Sem imagem da 1ª dobra</span>
                        <button className="btn-green btn-compact" disabled={busyId === o.id} onClick={() => captureOne(o)}>
                          {busyId === o.id ? 'Capturando…' : 'Capturar da página'}
                        </button>
                      </div>
                    )}
                    <div className="card-body">
                      <div className="img-actions">
                        {o.has_image && (
                          <>
                            <button disabled={busyId === o.id} onClick={() => captureOne(o)}>
                              Recapturar
                            </button>
                            <button onClick={() => removeImage(o)}>Remover</button>
                          </>
                        )}
                        <button onClick={() => onPickImage(o.id)}>{o.has_image ? 'Trocar imagem' : 'Enviar imagem'}</button>
                      </div>
                      <h2>
                        {o.title}{' '}
                        <button
                          className={o.is_favorite ? 'fav on' : 'fav'}
                          title={o.is_favorite ? 'Remover dos favoritos' : 'Favoritar'}
                          onClick={() => toggleFavorite(o)}
                        >
                          ★
                        </button>
                      </h2>
                      <p className="advertiser">{o.advertiser}</p>
                      <div className="badges">
                        <span className="badge country">{o.country}</span>
                        <span className="badge">{o.format}</span>
                        <span className="badge">{FUNNEL_LABEL[o.funnel] || o.funnel}</span>
                        {o.creatives_count >= 50 && <span className="badge hot">🔥 QUENTE</span>}
                        <span className={`badge status-${o.status}`}>{STATUS_LABEL[o.status]}</span>
                      </div>
                      <div className="metrics">
                        <div className="metric">
                          <span className="metric-value">{o.creatives_count}</span>
                          <span className="metric-label">criativos ativos</span>
                          <div className="progress">
                            <div style={{ width: `${Math.min(100, (o.creatives_count / 90) * 100)}%` }} />
                          </div>
                        </div>
                        <div className="metric">
                          <span className="metric-value">{o.days_active}</span>
                          <span className="metric-label">dias ativo</span>
                          {o.ad_start_date && <span className="metric-sub">desde {formatDate(o.ad_start_date)}</span>}
                        </div>
                        <div className="metric">
                          <span className="metric-value price">{o.price_text || '—'}</span>
                          <span className="metric-label">preço</span>
                        </div>
                      </div>
                      {outOfCriteria(o) && (
                        <p className="warn">
                          ⚠ Fora do critério — dias ativo &lt; {OUT_MIN_DAYS}, criativos &lt; {OUT_MIN_CREATIVES} ou &gt;{' '}
                          {OUT_MAX_CREATIVES}.
                        </p>
                      )}
                      {o.keyword && (
                        <p className="keyword">
                          Busca: <strong>{o.keyword}</strong>
                        </p>
                      )}
                      {o.notes && <NotesBlock notes={o.notes} />}
                      <div className="actions">
                        <a href={o.library_url} target="_blank" rel="noreferrer" className="btn-link">
                          Biblioteca
                        </a>
                        <a href={o.sales_url} target="_blank" rel="noreferrer" className="btn-link">
                          {FUNNEL_LABEL[o.funnel] || o.funnel}
                        </a>
                        <select value={o.status} onChange={(e) => setStatus(o, e.target.value)} aria-label="Status">
                          {STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {STATUS_LABEL[s]}
                            </option>
                          ))}
                        </select>
                        <button onClick={() => openModal(o)}>Editar</button>
                        <button
                          className={confirmDeleteId === o.id ? 'btn-danger' : ''}
                          onClick={() => deleteOffer(o)}
                        >
                          {confirmDeleteId === o.id ? 'Confirmar exclusão' : 'Excluir'}
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </section>
            )}
            <p className="muted results-line">
              Exibindo {offers.length} de {total} ofertas.
              {refreshing && <span className="refreshing">Atualizando…</span>}
            </p>
          </>
        )}

        {tab === 'movement' && (
          <section>
            <div className="section-head">
              <h2>Movimento de criativos</h2>
              <p className="muted">
                ▲ {movement.up.length} em crescimento · ▼ {movement.down.length} em queda · — {movement.stable.length} estáveis
              </p>
              <p className="muted">Variação de criativos entre as conferências diárias das 05h. Não muda com os filtros da aba Ofertas.</p>
            </div>
            {movementTotal === 0 ? (
              <div className="empty">
                <p>
                  <strong>Nenhum movimento registrado ainda.</strong>
                </p>
                <p>
                  A conferência diária das 05h ainda não registrou variação de criativos para nenhuma oferta. Assim que a
                  atualização das 05h rodar (via POST /api/sync/movement), as ofertas aparecem aqui separadas em Em
                  crescimento, Em queda e Estáveis — com o delta e a data de cada uma.
                </p>
              </div>
            ) : (
              <>
                {movement.up.length > 0 && (
                  <>
                    <h3 className="group-title up">▲ Em crescimento</h3>
                    {movement.up.map(({ o, m }) => (
                      <MovementRow key={o.id} o={o} delta={m.delta} date={m.date} />
                    ))}
                  </>
                )}
                {movement.down.length > 0 && (
                  <>
                    <h3 className="group-title down">▼ Em queda</h3>
                    {movement.down.map(({ o, m }) => (
                      <MovementRow key={o.id} o={o} delta={m.delta} date={m.date} />
                    ))}
                  </>
                )}
                {movement.stable.length > 0 && (
                  <>
                    <h3 className="group-title">— Estáveis</h3>
                    {movement.stable.map(({ o, m }) => (
                      <MovementRow key={o.id} o={o} delta={m.delta} date={m.date} />
                    ))}
                  </>
                )}
              </>
            )}
          </section>
        )}

        {tab === 'priority' && (
          <section>
            <div className="section-head">
              <h2>Prioridade para modelar</h2>
              <p className="muted">Ranking da revisão de potencial — do maior para o menor potencial de modelagem.</p>
              <p className="muted">Ranking total — não muda com os filtros da aba Ofertas.</p>
            </div>
            {priority.length === 0 ? (
              <div className="empty">
                <p>
                  <strong>Revisão de potencial ainda não feita.</strong>
                </p>
                <p>
                  Nenhuma oferta tem posição de prioridade registrada. A revisão de potencial (via POST /api/sync/priority)
                  define a ordem de modelagem.
                </p>
              </div>
            ) : (
              <ol className="priority-list">
                {priority.map(({ o, p }) => (
                  <li key={o.id} className="priority-row">
                    <span className="pos">#{p.rank}</span>
                    <div className="priority-main">
                      <strong>{o.title}</strong>
                      <span className="muted">
                        {o.country} · {o.advertiser} · {o.format}
                      </span>
                      <span className="muted">
                        {o.price_text} · {o.days_active} dias ativo · {o.creatives_count} criativos
                      </span>
                      {p.reason && <span className="reason">{p.reason}</span>}
                    </div>
                    <a href={o.library_url} target="_blank" rel="noreferrer" className="btn-link">
                      Biblioteca
                    </a>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}
      </div>

      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFileChosen} />

      {modal && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{modal.offer ? 'Editar oferta' : 'Nova oferta minerada'}</h2>
            <form onSubmit={submitForm}>
              <label>
                Título *
                <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
              </label>
              <div className="form-row">
                <label>
                  Anunciante
                  <input value={form.advertiser} onChange={(e) => setForm({ ...form, advertiser: e.target.value })} />
                </label>
                <label>
                  Palavra-chave
                  <input value={form.keyword} onChange={(e) => setForm({ ...form, keyword: e.target.value })} />
                </label>
              </div>
              <div className="form-row">
                <label>
                  País
                  <select value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })}>
                    {COUNTRIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Formato
                  <select value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value })}>
                    {FORMATS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Funil
                  <select value={form.funnel} onChange={(e) => setForm({ ...form, funnel: e.target.value })}>
                    {FUNNELS.map((f) => (
                      <option key={f} value={f}>
                        {FUNNEL_LABEL[f]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="form-row">
                <label>
                  Preço (texto)
                  <input value={form.price_text} onChange={(e) => setForm({ ...form, price_text: e.target.value })} placeholder="R$ 27" />
                </label>
                <label>
                  Preço (número)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="19.90"
                    value={form.price_value}
                    onChange={(e) => setForm({ ...form, price_value: e.target.value })}
                  />
                </label>
                <label>
                  Criativos
                  <input
                    type="number"
                    min="0"
                    value={form.creatives_count}
                    onChange={(e) => setForm({ ...form, creatives_count: e.target.value })}
                  />
                </label>
                <label>
                  Dias ativo
                  <input
                    type="number"
                    min="0"
                    value={form.days_active}
                    onChange={(e) => setForm({ ...form, days_active: e.target.value })}
                  />
                </label>
              </div>
              <div className="form-row">
                <label>
                  Anúncio ativo desde
                  <input
                    value={form.ad_start_date}
                    onChange={(e) => setForm({ ...form, ad_start_date: e.target.value })}
                    placeholder="23/10/2026"
                  />
                </label>
                <label>
                  Idioma
                  <input value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} placeholder="pt-BR" />
                </label>
              </div>
              <label>
                Link da Biblioteca *
                <input value={form.library_url} onChange={(e) => setForm({ ...form, library_url: e.target.value })} required />
              </label>
              <label>
                Link da página / VSL / TSL / quiz *
                <input value={form.sales_url} onChange={(e) => setForm({ ...form, sales_url: e.target.value })} required />
              </label>
              <label>
                Imagem da 1ª dobra
                <div className="img-upload">
                  {formImage ? (
                    <img src={formImage.preview} alt="Prévia da 1ª dobra" />
                  ) : modal.offer?.has_image ? (
                    <img src={modal.offer.image_url || ''} alt="1ª dobra atual" />
                  ) : (
                    <span className="muted">Nenhuma imagem selecionada</span>
                  )}
                  <button type="button" onClick={() => onPickImage('new')}>
                    {formImage || modal.offer?.has_image ? 'Trocar imagem' : 'Enviar imagem'}
                  </button>
                </div>
              </label>
              <label>
                Observações
                <textarea rows={4} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </label>
              {formError && <p className="form-error">{formError}</p>}
              <div className="modal-actions">
                <button type="button" onClick={() => setModal(null)}>
                  Cancelar
                </button>
                <button type="submit" className="btn-green">
                  {modal.offer ? 'Salvar alterações' : 'Registrar oferta'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/** Notas do card: mostra as 3 primeiras linhas e expande para o texto completo. */
function NotesBlock({ notes }: { notes: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = notes.length > 240;
  return (
    <div className="notes-wrap">
      <p className={expanded || !long ? 'notes' : 'notes clamped'}>{notes}</p>
      {long && (
        <button type="button" className="notes-toggle" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Ver menos' : 'Ver notas completas'}
        </button>
      )}
    </div>
  );
}

function MovementRow({ o, delta, date }: { o: Offer; delta: number; date: string }) {
  const cls = delta > 0 ? 'up' : delta < 0 ? 'down' : 'stable';
  return (
    <div className={`movement-row ${cls}`}>
      <div className="movement-main">
        <strong>{o.title}</strong>
        <span className="muted">
          {o.country} · {date ? `Movimento ${date}` : 'sem data'}
        </span>
      </div>
      <span className="movement-creatives">{o.creatives_count} criativos</span>
      <span className="movement-delta">
        {delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : '— estável'}
      </span>
      <a href={o.library_url} target="_blank" rel="noreferrer" className="btn-link">
        Biblioteca
      </a>
    </div>
  );
}
