// Utilidades HTTP para as serverless functions da Vercel (espelha venda-ativa).
export interface ReqLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  url?: string;
  body?: unknown;
}

export interface ResLike {
  status(code: number): ResLike;
  setHeader(name: string, value: string | string[]): void;
  json(data: unknown): void;
  end(data?: string): void;
}

export function sendJson(res: ResLike, status: number, data: unknown): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.json(data);
}

export function sendError(res: ResLike, status: number, message: string): void {
  sendJson(res, status, { ok: false, error: message });
}

export async function readJsonBody(req: ReqLike & { on?: unknown }): Promise<unknown> {
  if (req.body !== undefined && req.body !== null && req.body !== '') {
    if (typeof req.body === 'string') {
      try {
        return JSON.parse(req.body);
      } catch {
        return req.body;
      }
    }
    return req.body;
  }
  return null;
}

// Extrai o path relativo da URL (/api/offers/12 -> /offers/12).
export function apiPath(url: string | undefined): string {
  if (!url) return '/';
  const u = url.split('?')[0];
  return u.replace(/^\/api\/?/, '/') || '/';
}

export function queryParams(url: string | undefined): URLSearchParams {
  if (!url) return new URLSearchParams();
  const q = url.includes('?') ? url.split('?')[1] : '';
  return new URLSearchParams(q);
}
