import { classifyDeliveryStatus } from '../canvasUtils';
import {
  normalizeDeliverableStatus,
  type AssignmentRecord,
  type CompletenessCheckResult,
  type DeliverableStatus,
  type ExportGateResult,
} from './types';

/**
 * Sanitiza HTML do Canvas para texto limpo preservando quebras estruturais.
 */
export function sanitizeHtmlToText(html: string | null | undefined, maxLen = 12_000): string {
  if (!html) return '';
  const cleaned = String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trim()}\n[... conteúdo resumido por limite de tamanho ...]`;
}

/**
 * Neutraliza tentativas de fechar o bloco de dados não confiáveis (anti prompt injection).
 */
export function wrapUntrustedData(label: string, content: string): string {
  const safeContent = String(content || '')
    .replace(/<\/?DADOS_NAO_CONFIAVEIS[^>]*>/gi, '[TAG_REMOVIDA]')
    .trim();
  return `<DADOS_NAO_CONFIAVEIS fonte="${label}">\n${safeContent || '(vazio)'}\n</DADOS_NAO_CONFIAVEIS>`;
}

/**
 * Extrai marcadores `[PREENCHER: ...]` (ou `[PREENCHER]`) pendentes no texto final.
 */
export function findPendingPlaceholders(markdown: string): string[] {
  const text = String(markdown || '');
  const matches = text.match(/\[PREENCHER(?:\s*:[^\]]*)?\]/gi) || [];
  return matches.map((m) => m.trim());
}

/**
 * Regra rígida de validação: sem [PREENCHER] pendente, conteúdo não vazio e checagem de completude aprovada.
 */
export function canValidateDeliverable(
  markdown: string,
  completeness?: CompletenessCheckResult | null
): ExportGateResult {
  const pendingPlaceholders = findPendingPlaceholders(markdown);
  const reasons: string[] = [];

  if (!String(markdown || '').trim()) {
    reasons.push('O conteúdo da entrega está vazio.');
  }
  if (pendingPlaceholders.length > 0) {
    reasons.push(
      `Existem ${pendingPlaceholders.length} marcador(es) [PREENCHER] pendente(s) que precisam ser completados antes de validar.`
    );
  }
  if (completeness && completeness.expectedCount > 0 && !completeness.passed) {
    reasons.push(
      `Checagem de completude pendente: faltam resposta(s) para a(s) questão(ões) ${completeness.missingNumbers.join(', ')}.`
    );
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    pendingPlaceholders,
  };
}

/**
 * Regra rígida de publicação no GitHub: somente entregas com status 'validada',
 * sem [PREENCHER] pendente e que passaram pela checagem de completude.
 */
export function canPublishDeliverable(
  status: DeliverableStatus | string | null | undefined,
  markdown: string,
  completeness?: CompletenessCheckResult | null
): ExportGateResult {
  const normStatus = normalizeDeliverableStatus(status);
  const base = canValidateDeliverable(markdown, completeness);
  const reasons = [...base.reasons];

  if (normStatus !== 'validada') {
    reasons.unshift(
      normStatus === 'entrega_gerada'
        ? 'Esta versão já foi publicada como "Entrega gerada". Edite e valide novamente para publicar uma nova versão.'
        : 'A entrega precisa ser validada ("Validada (pronta)") manualmente por você antes de salvar no GitHub.'
    );
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    pendingPlaceholders: base.pendingPlaceholders,
  };
}

/**
 * Regra rígida de exportação: libera PDF/download final quando status === 'validada' ou 'entrega_gerada'
 * (ou legado 'pronta'), sem nenhum marcador `[PREENCHER: ...]` pendente e com completude aprovada.
 */
export function canExportDeliverable(
  status: DeliverableStatus | string | null | undefined,
  markdown: string,
  completeness?: CompletenessCheckResult | null
): ExportGateResult {
  const normStatus = normalizeDeliverableStatus(status);
  const base = canValidateDeliverable(markdown, completeness);
  const reasons = [...base.reasons];

  if (normStatus !== 'validada' && normStatus !== 'entrega_gerada') {
    reasons.unshift('A entrega precisa ser revisada e marcada como "Validada (pronta)" antes de exportar.');
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    pendingPlaceholders: base.pendingPlaceholders,
  };
}

/**
 * Transição determinística ao editar o texto:
 * - Editar uma entrega já 'entrega_gerada', 'validada' ou 'rascunho' volta o status para 'revisada_por_mim'.
 */
export function transitionStatusOnEdit(
  currentStatus: DeliverableStatus | string | null | undefined,
  prevMarkdown: string,
  nextMarkdown: string
): DeliverableStatus {
  const norm = normalizeDeliverableStatus(currentStatus);
  if (prevMarkdown !== nextMarkdown) {
    return 'revisada_por_mim';
  }
  return norm;
}

/**
 * Transição determinística após tentativa de commit no GitHub:
 * - Só muda para 'entrega_gerada' após o commit ser confirmado;
 * - Se falhar, mantém 'validada'.
 */
export function transitionStatusAfterGithubCommit(
  currentStatus: DeliverableStatus | string | null | undefined,
  commitSucceeded: boolean
): DeliverableStatus {
  const norm = normalizeDeliverableStatus(currentStatus);
  if (commitSucceeded) return 'entrega_gerada';
  return norm === 'validada' ? 'validada' : norm;
}

/**
 * Indica se o trabalho está pronto para envio manual no Canvas:
 * entrega já publicada ('entrega_gerada') enquanto o Canvas ainda reporta 'pendente' ou 'atrasado'.
 * Assim que o sync detectar 'entregue' ou 'corrigido', deixa de contar como "pronta para enviar".
 */
export function isReadyToSubmitInCanvas(
  deliverableStatus: DeliverableStatus | string | null | undefined,
  canvasDeliveryStatus: string | null | undefined
): boolean {
  if (deliverableStatus !== 'entrega_gerada') return false;
  return canvasDeliveryStatus === 'pendente' || canvasDeliveryStatus === 'atrasado';
}

export function countReadyToSubmit(
  items: Array<{ deliverableStatus?: string | null; canvasDeliveryStatus: string | null | undefined }>
): number {
  let count = 0;
  for (const item of items) {
    if (isReadyToSubmitInCanvas(item.deliverableStatus, item.canvasDeliveryStatus)) {
      count += 1;
    }
  }
  return count;
}

