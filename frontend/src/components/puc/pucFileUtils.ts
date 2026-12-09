export interface PucFile {
  id: number;
  courseId: number;
  displayName: string;
  filename: string;
  originPath: string;
  size: number;
  contentType: string;
  updatedAt: string | null;
  htmlUrl: string | null;
  source?: 'course' | 'assignment' | 'submission';
  assignmentName?: string | null;
}

export type FileCategoryKey =
  | 'trabalhos'
  | 'entregas'
  | 'aulas'
  | 'exercicios'
  | 'provas'
  | 'codigo'
  | 'outros';

export const FILE_CATEGORIES: Array<{ key: FileCategoryKey; label: string }> = [
  { key: 'trabalhos', label: 'Trabalhos e Sprints' },
  { key: 'entregas', label: 'Minhas Entregas' },
  { key: 'aulas', label: 'Aulas e Slides' },
  { key: 'exercicios', label: 'Listas e Exercícios' },
  { key: 'provas', label: 'Provas e Avaliações' },
  { key: 'codigo', label: 'Código e Dados' },
  { key: 'outros', label: 'Outros Materiais' },
];

export const FILE_CATEGORY_LABEL: Record<FileCategoryKey, string> = Object.fromEntries(
  FILE_CATEGORIES.map((c) => [c.key, c.label])
) as Record<FileCategoryKey, string>;

const CODE_DATA_EXTS = new Set([
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz',
  'java', 'py', 'js', 'ts', 'tsx', 'jsx', 'c', 'cpp', 'h', 'hpp', 'cs',
  'go', 'rs', 'rb', 'php', 'sql', 'json', 'csv', 'xml', 'yaml', 'yml',
  'html', 'css', 'scss', 'ipynb', 'sh', 'bat', 'jar', 'class', 'md',
]);

export function normalizePucMatch(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function getFileExtension(file: PucFile): string {
  const candidate = (file.filename || file.displayName || '').trim();
  const match = candidate.match(/\.([a-z0-9]{1,8})$/i);
  return match ? match[1].toLowerCase() : '';
}

export function categorizePucFile(file: PucFile): FileCategoryKey {
  if (file.source === 'submission') return 'entregas';
  if (file.source === 'assignment') return 'trabalhos';

  const haystack = normalizePucMatch(
    `${file.originPath || ''} ${file.displayName || ''} ${file.filename || ''} ${file.assignmentName || ''}`
  );
  const ext = getFileExtension(file);
  const ct = (file.contentType || '').toLowerCase();

  if (/\b(minhas entregas|submissao|submissoes)\b/.test(haystack)) {
    return 'entregas';
  }
  if (
    /\b(sprint|trabalho|trabalhos|tp\d*|projeto|enunciado|especificacao|especificacoes|rubrica|roteiro|entrega|pratica|laboratorio|lab\s*\d*)\b/.test(
      haystack
    )
  ) {
    return 'trabalhos';
  }
  if (/\b(prova|provas|avaliacao|avaliacoes|exame|simulado|p1|p2|p3|substitutiva)\b/.test(haystack)) {
    return 'provas';
  }
  if (
    /\b(lista|listas|exercicio|exercicios|questao|questoes|fixacao|revisao|estudo dirigido|gabarito|atividade|atividades)\b/.test(
      haystack
    )
  ) {
    return 'exercicios';
  }
  if (
    ext === 'ppt' ||
    ext === 'pptx' ||
    ext === 'key' ||
    ext === 'odp' ||
    ct.includes('presentation') ||
    ct.includes('powerpoint') ||
    /\b(aula|aulas|slide|slides|unidade|unidades|capitulo|cap\s*\d+|modulo|tema|semana|apostila|introducao|conteudo|teoria|plano de ensino|cronograma)\b/.test(
      haystack
    )
  ) {
    return 'aulas';
  }
  if (CODE_DATA_EXTS.has(ext) || ct.includes('zip') || ct.includes('json') || ct.includes('csv')) {
    return 'codigo';
  }
  return 'outros';
}

const COMPACT_PART_TAG_RE =
  /\(\s*p(\d{1,2})\s*\)|\b(tp\d*|trabalho\s+pratico|projeto)\s*[-–—:]+\s*\(?p(\d{1,2})\)?/i;
const SEQ_PART_TAG_RE =
  /\b(parte|etapa|fase|sprint|marco|entrega\s+parcial|entrega|modulo|estagio|versao|iteracao|passo|bloco)\s*(?:n[º°o.]?\s*)?(\d+|[ivx]{1,4})\b/i;
const FINAL_PART_TAG_RE =
  /\b(parte|etapa|fase|sprint|marco|entrega|modulo|estagio|versao|iteracao|passo|bloco)\s*(?:[-–—:]\s*)?(final|conclusao|encerramento)\b|\b(ultima|ultimo)\s+(parte|etapa|fase|sprint|marco|entrega|modulo|estagio|versao|iteracao|passo|bloco)\b/i;

function romanTokenToNumber(token: string): number | null {
  const map: Record<string, number> = {
    i: 1,
    ii: 2,
    iii: 3,
    iv: 4,
    v: 5,
    vi: 6,
    vii: 7,
    viii: 8,
    ix: 9,
    x: 10,
  };
  return map[token.toLowerCase()] ?? null;
}

export function extractProjectPartSignature(
  name: string
): { prefix: string; keyword: string | null; partNum: number } | null {
  const norm = normalizePucMatch(name).trim();

  const sm = norm.match(SEQ_PART_TAG_RE);
  if (sm) {
    const keyword = sm[1].replace(/\s+/g, ' ').trim();
    const rawNum = sm[2];
    const partNum = /^\d+$/.test(rawNum) ? Number(rawNum) : romanTokenToNumber(rawNum);
    if (partNum && partNum > 0) {
      const prefix = norm
        .replace(SEQ_PART_TAG_RE, ' ')
        .replace(/[-–—:|()[\]/]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return { prefix, keyword, partNum };
    }
  }

  const fm = norm.match(FINAL_PART_TAG_RE);
  if (fm) {
    const keyword = (fm[1] || fm[4] || '').replace(/\s+/g, ' ').trim();
    if (keyword) {
      const prefix = norm
        .replace(FINAL_PART_TAG_RE, ' ')
        .replace(/[-–—:|()[\]/]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return { prefix, keyword, partNum: 9999 };
    }
  }

  const m = norm.match(COMPACT_PART_TAG_RE);
  if (!m) return null;
  const partNum = Number(m[1] || m[3]);
  if (!Number.isFinite(partNum) || partNum <= 0) return null;
  const prefixMatch = norm.match(/^([a-z0-9]+(?:\s+[a-z0-9]+)?)\s*[-–—:]/);
  const prefix = (m[2] || prefixMatch?.[1] || '').trim();
  if (!prefix) return null;
  return { prefix, keyword: 'p', partNum };
}
