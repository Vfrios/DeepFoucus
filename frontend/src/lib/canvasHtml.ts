import DOMPurify from 'dompurify';

const CANVAS_ORIGIN = 'https://pucminas.instructure.com';
const TIME_ZONE = 'America/Sao_Paulo';

export type DeliveryStatus =
  | 'corrigido'
  | 'entregue'
  | 'pendente'
  | 'atrasado'
  | 'dispensado'
  | 'sem_entrega_online';

export function formatSaoPauloDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return `${min}m ${remSec}s`;
}

/**
 * Formata notas/pontos evitando ruído de ponto flutuante (ex.: 3.399999999999999 -> "3.4").
 * Arredonda para até 2 casas decimais e remove zeros à direita.
 */
export function formatGradeValue(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return rounded === 0 ? '0' : String(rounded);
}

export function statusBadgeInfo(
  status: DeliveryStatus,
  score?: number | null,
  pointsPossible?: number | null,
  grade?: string | null
): { label: string; tone: 'ok' | 'accent' | 'warm' | 'danger' | 'muted' } {
  switch (status) {
    case 'corrigido': {
      const note =
        typeof score === 'number' && typeof pointsPossible === 'number'
          ? `${formatGradeValue(score)}/${formatGradeValue(pointsPossible)}`
          : grade || (typeof score === 'number' ? formatGradeValue(score) : '');
      return { label: note ? `Corrigido (${note})` : 'Corrigido', tone: 'accent' };
    }
    case 'entregue':
      return { label: 'Entregue', tone: 'ok' };
    case 'atrasado':
      return { label: 'Atrasado', tone: 'danger' };
    case 'pendente':
      return { label: 'Pendente', tone: 'warm' };
    case 'dispensado':
      return { label: 'Dispensado', tone: 'muted' };
    case 'sem_entrega_online':
      return { label: 'Sem entrega online', tone: 'muted' };
  }
}

export function isDueTodaySaoPaulo(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE });
  return fmt.format(d) === fmt.format(new Date());
}

export function isDueWithinDaysSaoPaulo(iso: string | null | undefined, days: number): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const todayStr = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE }).format(new Date());
  const start = new Date(`${todayStr}T00:00:00.000-03:00`).getTime();
  const end = start + days * 24 * 60 * 60 * 1000 - 1;
  return d.getTime() >= start && d.getTime() <= end;
}

/**
 * Sanitiza HTML vindo do Canvas com DOMPurify e converte URLs relativas
 * (`/courses/...`, `/files/...`) em absolutas para `https://pucminas.instructure.com`.
 */
export function sanitizeCanvasHtml(rawHtml: string | null | undefined): string {
  if (!rawHtml) return '';
  const clean = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    ADD_ATTR: ['target', 'rel'],
  });

  if (typeof document === 'undefined') return clean;
  const tpl = document.createElement('template');
  tpl.innerHTML = clean;

  tpl.content.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (href.startsWith('/')) {
      a.setAttribute('href', `${CANVAS_ORIGIN}${href}`);
    }
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });

  tpl.content.querySelectorAll('img[src]').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (src.startsWith('/')) {
      img.setAttribute('src', `${CANVAS_ORIGIN}${src}`);
    }
    img.setAttribute('loading', 'lazy');
  });

  return tpl.innerHTML;
}

function escapeMarkdownHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineMarkdownHtml(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

/**
 * Converte Markdown simples (títulos, listas, tabelas, blocos de código, citações, negrito/itálico)
 * em HTML seguro (todo conteúdo é escapado antes da formatação).
 */
export function renderMarkdownToHtml(markdown: string): string {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCode = false;
  let listType: 'ul' | 'ol' | null = null;
  let inTable = false;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };
  const closeTable = () => {
    if (inTable) {
      out.push('</tbody></table>');
      inTable = false;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      closeList();
      closeTable();
      if (!inCode) {
        out.push('<pre><code>');
        inCode = true;
      } else {
        out.push('</code></pre>');
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      out.push(`${escapeMarkdownHtml(line)}\n`);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      closeTable();
      continue;
    }

    if (/^([-*_]){3,}$/.test(trimmed)) {
      closeList();
      closeTable();
      out.push('<hr />');
      continue;
    }

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      closeList();
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => renderInlineMarkdownHtml(escapeMarkdownHtml(c.trim())));
      const isSeparator = cells.every((c) => /^:?-{2,}:?$/.test(c));
      if (isSeparator) continue;
      if (!inTable) {
        const nextLine = (lines[i + 1] || '').trim();
        const nextIsSep =
          nextLine.startsWith('|') &&
          nextLine
            .slice(1, -1)
            .split('|')
            .every((c) => /^:?-{2,}:?$/.test(c.trim()));
        if (nextIsSep) {
          out.push(
            `<table><thead><tr>${cells.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>`
          );
          inTable = true;
          continue;
        }
        out.push('<table><tbody>');
        inTable = true;
      }
      out.push(`<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`);
      continue;
    }
    closeTable();

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      closeList();
      const level = Math.min(headingMatch[1].length, 4);
      out.push(`<h${level}>${renderInlineMarkdownHtml(escapeMarkdownHtml(headingMatch[2]))}</h${level}>`);
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      closeList();
      out.push(`<blockquote>${renderInlineMarkdownHtml(escapeMarkdownHtml(quoteMatch[1]))}</blockquote>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${renderInlineMarkdownHtml(escapeMarkdownHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (listType !== 'ol') {
        closeList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${renderInlineMarkdownHtml(escapeMarkdownHtml(olMatch[1]))}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${renderInlineMarkdownHtml(escapeMarkdownHtml(trimmed))}</p>`);
  }

  closeList();
  closeTable();
  if (inCode) out.push('</code></pre>');
  return out.join('');
}
