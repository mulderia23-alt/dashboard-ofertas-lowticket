// Formato das linhas de movimento e prioridade dentro de `notes`.
// O artefato lia essas linhas por regex; o standalone lê as colunas
// dedicadas (movement_delta/movement_date, priority_rank/priority_reason),
// mas TODA escrita mantém a linha no formato original no notes, para
// compatibilidade com os workers do Muse.

export const MOVEMENT_LINE = /^Movimento \d{2}\/\d{2}:.*$/m;
export const PRIORITY_LINE = /^Prioridade modelagem:.*$/m;

export function movementLine(date: string, delta: number): string {
  if (delta > 0) return `Movimento ${date}: ▲ +${delta} criativos`;
  if (delta < 0) return `Movimento ${date}: ▼ ${delta} criativos`;
  return `Movimento ${date}: — estável`;
}

export function priorityLine(rank: number, reason: string): string {
  return `Prioridade modelagem: #${rank} — ${reason}`;
}

/** Remove a linha antiga (se houver) e acrescenta a nova no fim do notes. */
export function upsertNoteLine(notes: string, pattern: RegExp, line: string): string {
  const base = (notes || '')
    .split('\n')
    .filter((l) => !pattern.test(l))
    .join('\n')
    .trimEnd();
  return base ? `${base}\n${line}` : line;
}

export function removeNoteLine(notes: string, pattern: RegExp): string {
  return (notes || '')
    .split('\n')
    .filter((l) => !pattern.test(l))
    .join('\n')
    .trimEnd();
}

/** Extrai a ÚLTIMA linha de movimento do notes (compat: import do artefato). */
export function parseMovementFromNotes(notes: string): { delta: number; date: string } | null {
  const lines = (notes || '').split('\n').filter((l) => l.startsWith('Movimento '));
  if (lines.length === 0) return null;
  const last = lines[lines.length - 1];
  const m = /^Movimento (\d{2}\/\d{2}): (.*)$/.exec(last);
  if (!m) return null;
  const body = m[2];
  if (body.includes('estável')) return { delta: 0, date: m[1] };
  const d = /([+-]?\d+)/.exec(body.replace('▲', '').replace('▼', ''));
  if (!d) return null;
  const delta = parseInt(d[1], 10);
  return { delta: body.includes('▼') ? -Math.abs(delta) : Math.abs(delta), date: m[1] };
}

/** Extrai a ÚLTIMA linha de prioridade do notes (compat: import do artefato). */
export function parsePriorityFromNotes(notes: string): { rank: number; reason: string } | null {
  const lines = (notes || '').split('\n').filter((l) => l.startsWith('Prioridade modelagem:'));
  if (lines.length === 0) return null;
  const last = lines[lines.length - 1];
  const m = /^Prioridade modelagem: #(\d+) — (.*)$/.exec(last);
  if (!m) return null;
  return { rank: parseInt(m[1], 10), reason: m[2].trim() };
}
