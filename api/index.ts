// Entrada da API do painel na Vercel: /api/* .
import { handleDashboardApi } from '../server/routes.js';

export default async function handler(req: any, res: any): Promise<void> {
  await handleDashboardApi(req, res);
}
