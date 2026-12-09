import { normalizeText } from '../canvasUtils';
import {
  CONTEXT_STOP_WORDS,
  type AssignmentDeliveryFormat,
  type AssignmentRecord,
  type CompletenessCheckResult,
  type DetectedQuestionsSummary,
  type ExtractedAttachmentText,
  type GenerationSourceRef,
  type TitleDivergenceResult,
  type UnderstandingAttachmentItem,
  type UnderstandingSummary,
} from './types';
import { sanitizeHtmlToText } from './deliverableWorkflow';

export function assignmentExpectsCode(assignment: AssignmentRecord): boolean {
  const combined = normalizeText(
    `${assignment.name || ''} ${sanitizeHtmlToText(assignment.description, 4000)} ${(assignment.rubric || [])
      .map((r) => `${r.description} ${r.long_description || ''}`)
      .join(' ')}`
  );
  return /\b(codigo|código|repositorio|repositório|github|git|python|java|javascript|typescript|c\+\+|csharp|c#|html|css|sql|algoritmo|programa|implementar|implementacao|implementação|api|endpoint|classe|funcoes|funções|script|readme)\b/i.test(
    combined
  );
}

// ---- Extração de anexos do HTML, Detecção de Formato, Questões, Divergência e Entendimento ----

export interface CanvasHtmlFileRef {
  fileId: number;
  label: string;
}

/**
 * Extrai referências a arquivos do Canvas (/courses/:cid/files/:id ou /files/:id)
 * embutidas no HTML do enunciado (assignment.description).
 */
export function extractCanvasFileRefsFromHtml(html: string | null | undefined): CanvasHtmlFileRef[] {
  if (!html) return [];
  const raw = String(html);
  const byId = new Map<number, string>();

  // 1. Tags <a> com href ou data-api-endpoint apontando para /files/:id
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(raw)) !== null) {
    const attrs = match[1] || '';
    const innerText = sanitizeHtmlToText(match[2], 200).trim();
    const idMatch =
      attrs.match(/(?:href|data-api-endpoint)\s*=\s*["'][^"']*\/files\/(\d+)/i) ||
      attrs.match(/data-id\s*=\s*["'](\d+)["']/i);
    if (idMatch) {
      const fid = Number(idMatch[1]);
      if (Number.isSafeInteger(fid) && fid > 0 && !byId.has(fid)) {
        const titleAttr = attrs.match(/title\s*=\s*["']([^"']+)["']/i)?.[1]?.trim();
        byId.set(fid, innerText || titleAttr || `arquivo-${fid}`);
      }
    }
  }

  // 2. Qualquer outra URL /files/:id (ex.: iframe, embed, link solto)
  const genericRegex = /\/files\/(\d+)(?:\/download|\?|["'\s<]|$)/gi;
  while ((match = genericRegex.exec(raw)) !== null) {
    const fid = Number(match[1]);
    if (Number.isSafeInteger(fid) && fid > 0 && !byId.has(fid)) {
      byId.set(fid, `arquivo-${fid}`);
    }
  }

  return Array.from(byId.entries()).map(([fileId, label]) => ({ fileId, label }));
}

const HANDWRITTEN_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'manuscrito', regex: /\bmanuscrit[oa]s?\b/i },
  { label: 'à mão', regex: /\ba\s+mao\b/i },
  { label: 'digitalize', regex: /\bdigitaliz(?:e|ar|ado|ada|acao)\b/i },
  { label: 'escanear', regex: /\b(?:escane(?:ar|ie|ado|ada)|scan(?:ear|ner)?)\b/i },
  { label: 'folha', regex: /\b(?:em\s+folha|na\s+folha|folha\s+(?:a4|de\s+papel|pautada|sulfite|separada|anexa)|copi(?:ar|e)\s+(?:em|na)\s+folha)\b/i },
  { label: 'caderno', regex: /\b(?:no\s+caderno|folha\s+de\s+caderno)\b/i },
  { label: 'copiar à mão', regex: /\bcopi(?:ar|e)\s+a\s+mao\b/i },
  { label: 'escrever à mão', regex: /\bescrev(?:er|a)\s+a\s+mao\b/i },
  { label: 'foto da folha', regex: /\b(?:foto\s+da\s+folha|fotograf(?:ar|e)\s+(?:a\s+folha|suas?\s+respostas?))\b/i },
];

export function detectHandwrittenFormat(text: string): {
  isHandwritten: boolean;
  matchedKeywords: string[];
} {
  const norm = normalizeText(String(text || ''));
  const matched: string[] = [];
  for (const p of HANDWRITTEN_PATTERNS) {
    if (p.regex.test(norm)) {
      matched.push(p.label);
    }
  }
  return {
    isHandwritten: matched.length > 0,
    matchedKeywords: matched,
  };
}

export function detectIsGroupAssignment(assignment: AssignmentRecord, combinedText: string): boolean {
  if (typeof assignment.group_category_id === 'number' && assignment.group_category_id > 0) {
    return true;
  }
  const norm = normalizeText(`${assignment.name || ''} ${combinedText}`);
  if (/\b(individual|trabalho individual|atividade individual|entrega individual)\b/i.test(norm)) {
    return false;
  }
  return /\b(em grupo|em equipe|em dupla|em trio|integrantes do grupo|membros do grupo|trabalho em grupo)\b/i.test(
    norm
  );
}

export function detectAssignmentFormat(
  assignment: AssignmentRecord,
  combinedText: string
): {
  format: AssignmentDeliveryFormat;
  isHandwritten: boolean;
  matchedKeywords: string[];
} {
  const hw = detectHandwrittenFormat(`${assignment.name || ''}\n${combinedText}`);
  if (hw.isHandwritten) {
    return { format: 'manuscrito', isHandwritten: true, matchedKeywords: hw.matchedKeywords };
  }

  const subTypes = (assignment.submission_types || []).map((s) => String(s).toLowerCase());
  if (assignmentExpectsCode(assignment)) {
    return { format: 'codigo', isHandwritten: false, matchedKeywords: [] };
  }
  if (subTypes.includes('online_url') && !subTypes.includes('online_upload') && !subTypes.includes('online_text_entry')) {
    return { format: 'link', isHandwritten: false, matchedKeywords: [] };
  }
  if (subTypes.includes('online_text_entry') && !subTypes.includes('online_upload')) {
    return { format: 'digitado', isHandwritten: false, matchedKeywords: [] };
  }
  if (subTypes.includes('online_upload')) {
    const norm = normalizeText(combinedText);
    if (/\b(redacao|redação|relatorio|relatório|artigo|resenha|dissertacao|dissertação|word|docx|pdf|lista|questoes|questões|perguntas|exercicio|exercício)\b/i.test(norm)) {
      return { format: 'digitado', isHandwritten: false, matchedKeywords: [] };
    }
    return { format: 'arquivo', isHandwritten: false, matchedKeywords: [] };
  }
  return { format: 'digitado', isHandwritten: false, matchedKeywords: [] };
}

/**
 * Extrai identificadores numéricos relevantes (ex.: "exercício 7", "lista 3", "prova 2", "parte 1")
 * para comparar título do trabalho no Canvas vs título/nome do anexo.
 */
function extractNumberedLabel(text: string): { kind: string; num: number } | null {
  const norm = normalizeText(text);
  const m = norm.match(
    /\b(exercicio|lista|atividade|trabalho|prova|avalia[cç]ao|avaliacao|parte|etapa|fase|modulo|estudo\s+dirigido|pratica|laboratorio|lab|capitulo|unidade)\s*(?:n[º°o.]?\s*|de\s+|da\s+|do\s+|prova\s+)?(\d{1,3})\b/i
  );
  if (!m) return null;
  return { kind: m[1].replace(/\s+/g, ' '), num: Number(m[2]) };
}

/**
 * Detecta divergência entre título/numeração do trabalho no Canvas e os anexos lidos.
 * Ex.: trabalho "Exercício 7" com anexo "Exercício 6.pdf" ou "Lista prova 3.pdf".
 */
export function detectTitleDivergence(
  assignmentName: string,
  attachments: Array<{ name: string; text?: string }>
): TitleDivergenceResult {
  if (!attachments || attachments.length === 0) {
    return { hasDivergence: false, reason: null, detectedAttachmentTitle: null };
  }

  const assignLabel = extractNumberedLabel(assignmentName);
  const assignTokens = new Set(
    normalizeText(assignmentName)
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !CONTEXT_STOP_WORDS.has(t))
  );

  for (const att of attachments) {
    const cleanFileName = String(att.name || '').replace(/\.[a-z0-9]{2,5}$/i, '');
    const firstLines = String(att.text || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 4)
      .slice(0, 4)
      .join(' ');

    const attLabelFromName = extractNumberedLabel(cleanFileName);
    const attLabelFromText = extractNumberedLabel(firstLines);
    const attLabel = attLabelFromName || attLabelFromText;
    const detectedTitle = cleanFileName || firstLines.slice(0, 80) || null;

    // Caso 1: ambos têm numeração explícita (ex.: Exercício 7 vs Exercício 6, ou Exercício 7 vs Lista 3)
    if (assignLabel && attLabel) {
      if (assignLabel.num !== attLabel.num) {
        return {
          hasDivergence: true,
          reason: `O trabalho no Canvas se chama "${assignmentName}" (nº ${assignLabel.num}), mas o anexo "${att.name}" indica "${attLabel.kind} ${attLabel.num}". Confirme se o anexo pertence mesmo a este trabalho.`,
          detectedAttachmentTitle: detectedTitle,
        };
      }
    }

    // Caso 2: o nome do anexo parece ser claramente outro tipo/título numerado sem sobreposição com o nome do trabalho
    if (attLabelFromName && assignTokens.size >= 1) {
      const attTokens = normalizeText(cleanFileName)
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3 && !CONTEXT_STOP_WORDS.has(t));
      const overlap = attTokens.filter((t) => assignTokens.has(t));
      if (attTokens.length >= 2 && overlap.length === 0) {
        return {
          hasDivergence: true,
          reason: `O título do trabalho no Canvas ("${assignmentName}") diverge do nome do anexo ("${att.name}"). Confirme antes de gerar.`,
          detectedAttachmentTitle: detectedTitle,
        };
      }
    }
  }

  return { hasDivergence: false, reason: null, detectedAttachmentTitle: null };
}

/**
 * Detecta questões numeradas (fechadas, abertas e outras como palavras cruzadas/grades/figuras)
 * a partir do texto do enunciado e anexos.
 */
export function detectQuestionsFromText(text: string): DetectedQuestionsSummary {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const norm = normalizeText(raw);

  const hasCrosswordOrGrid =
    /\b(palavra[s]?\s+cruzada[s]?|cruzadinha|caca[\s-]?palavras|grade\s+(?:de\s+palavras|abaixo|a\s+seguir)|horizontal\s*[:/]\s*vertical|horizontais\s+e\s+verticais)\b/i.test(
      norm
    );
  const hasFiguresOrTables =
    /\b(figura\s*\d*|diagrama|grafico|gr[aá]fico|tabela\s*\d*|imagem\s*\d*|observe\s+a\s+(?:figura|imagem|tabela|grade)|esquema\s+abaixo)\b/i.test(
      norm
    );

  // Localiza inícios de questões numeradas:
  // "1.", "1)", "01 -", "Questão 1", "Questao 1:", "Q1.", "Pergunta 1"
  const lines = raw.split('\n');
  const questionBlocks: Array<{ num: number; startLine: number; body: string }> = [];
  const seenNums = new Set<number>();

  const questionStartRegex =
    /^\s*(?:(?:quest[aã]o|pergunta|exerc[ií]cio|item|q)\s*(?:n[º°o.]?\s*)?(\d{1,3})\s*[:.)\-–—]?|(\d{1,3})\s*[.)\-–—]\s+(?=\S))/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(questionStartRegex);
    if (!m) continue;
    const num = Number(m[1] || m[2]);
    if (!Number.isFinite(num) || num <= 0 || num > 200) continue;

    // Ignorar números soltos que parecem datas (ex.: "2026 - ...") ou anos ou listas de subitens fora de ordem absurda
    if (num > 100 && !seenNums.has(num - 1)) continue;
    // Se já vimos esse número, só ignora duplicatas (ex.: enumeração de cruzadinha)
    if (seenNums.has(num)) continue;

    seenNums.add(num);
    questionBlocks.push({ num, startLine: i, body: line });
  }

  // Anexar corpo de cada questão até a próxima questão
  for (let idx = 0; idx < questionBlocks.length; idx++) {
    const start = questionBlocks[idx].startLine;
    const end = idx + 1 < questionBlocks.length ? questionBlocks[idx + 1].startLine : lines.length;
    questionBlocks[idx].body = lines.slice(start, end).join('\n');
  }

  let closed = 0;
  let open = 0;
  let other = 0;

  for (const qb of questionBlocks) {
    const body = qb.body;
    const bodyNorm = normalizeText(body);

    // Detecta se é palavra cruzada / grade
    if (/\b(palavra[s]?\s+cruzada|cruzadinha|grade|preencha\s+o\s+quadro|complete\s+a\s+tabela)\b/i.test(bodyNorm)) {
      other += 1;
      continue;
    }

    // Detecta alternativas de múltipla escolha: pelo menos 2 alternativas a) b) c) d) ou (a) (b) ou A. B.
    const altMatches = body.match(/(?:^|\n|\s)(?:\(?[a-eA-E]\)|[a-eA-E]\.\s+\S|\([a-eA-E]\)\s+\S)/g) || [];
    const distinctAlts = new Set(
      altMatches
        .map((s) => s.match(/[a-eA-E]/)?.[0]?.toLowerCase())
        .filter((x): x is string => Boolean(x))
    );

    if (distinctAlts.size >= 3 || (distinctAlts.size >= 2 && /\b(assinale|marque|alternativa|correta|incorreta|verdadeiro|falso|v\s*ou\s*f)\b/i.test(bodyNorm))) {
      closed += 1;
    } else {
      open += 1;
    }
  }

  // Se há palavra cruzada no texto mas não foi contada como questão numerada, adiciona 1 em other
  if (hasCrosswordOrGrid && other === 0) {
    other += 1;
  }

  const questionNumbers = questionBlocks.map((q) => q.num).sort((a, b) => a - b);

  return {
    total: questionNumbers.length + (hasCrosswordOrGrid && !questionBlocks.some((q) => /\b(cruzada|cruzadinha|grade)\b/i.test(normalizeText(q.body))) ? 1 : 0),
    closed,
    open,
    other,
    questionNumbers,
    hasCrosswordOrGrid,
    hasFiguresOrTables,
  };
}

/**
 * Checagem de completude por questão: compara o conjunto de questões numeradas detectadas
 * no enunciado/anexo com as questões efetivamente respondidas no markdown gerado.
 */
export function checkAnswerCompleteness(
  expectedQuestionNumbers: number[],
  generatedMarkdown: string
): CompletenessCheckResult {
  const uniqueExpected = Array.from(new Set(expectedQuestionNumbers.filter((n) => Number.isFinite(n) && n > 0))).sort(
    (a, b) => a - b
  );
  if (uniqueExpected.length === 0) {
    return {
      expectedCount: 0,
      answeredCount: 0,
      expectedNumbers: [],
      answeredNumbers: [],
      missingNumbers: [],
      passed: true,
    };
  }

  const text = String(generatedMarkdown || '');
  const answeredNumbers: number[] = [];
  const missingNumbers: number[] = [];

  for (const num of uniqueExpected) {
    // Aceita padrões:
    // "1 - b", "1) ...", "1. ...", "**1.**", "### Questão 2", "Q1 -", "01 - b", "3 (horizontal, 3 letras): TCP"
    const padded = num < 10 ? `0?${num}` : `${num}`;
    const pattern = new RegExp(
      `(?:^|\\n)\\s*(?:(?:#{1,6}\\s*)?(?:\\*\\*)?(?:quest[aã]o|pergunta|exerc[ií]cio|q)\\s*${padded}(?:\\*\\*)?(?:\\s*[-–—.)\\]:(]|\\s*(?=\\n|$))|(?:#{1,6}\\s*)?(?:\\*\\*)?${padded}(?:\\*\\*)?\\s*(?:[-–—.)\\]:(]|\\s+-\\s+))`,
      'i'
    );
    if (pattern.test(text)) {
      answeredNumbers.push(num);
    } else {
      missingNumbers.push(num);
    }
  }

  return {
    expectedCount: uniqueExpected.length,
    answeredCount: answeredNumbers.length,
    expectedNumbers: uniqueExpected,
    answeredNumbers,
    missingNumbers,
    passed: missingNumbers.length === 0,
  };
}

/**
 * Decide se um PDF precisa de leitura multimodal (visão com Gemini):
 * - texto extraído curto demais para o nº de páginas (< 120 chars/página)
 * - presença de palavras cruzadas, grades, tabelas, figuras ou diagramas
 */
export function shouldUseVisionForPdf(params: {
  pages: number;
  extractedChars: number;
  text: string;
}): { needsVision: boolean; reason: string | null } {
  const pages = Math.max(1, params.pages || 1);
  const charsPerPage = params.extractedChars / pages;
  const norm = normalizeText(params.text || '');

  if (params.extractedChars === 0) {
    return { needsVision: true, reason: 'PDF sem texto extraível (provavelmente escaneado ou baseado em imagens).' };
  }
  if (charsPerPage < 120) {
    return {
      needsVision: true,
      reason: `Pouco texto extraído (${params.extractedChars} chars em ${pages} pág. — ${Math.round(charsPerPage)} chars/pág.).`,
    };
  }
  if (/\b(palavra[s]?\s+cruzada[s]?|cruzadinha|caca[\s-]?palavras|grade\s+abaixo|horizontais\s+e\s+verticais)\b/i.test(norm)) {
    return { needsVision: true, reason: 'PDF contém palavra cruzada ou grade visual.' };
  }
  if (/\b(figura\s*\d*|diagrama|grafico|gr[aá]fico|tabela\s*\d*|observe\s+a\s+(?:figura|imagem|tabela|grade)|esquema)\b/i.test(norm)) {
    return { needsVision: true, reason: 'PDF referencia figuras, diagramas ou tabelas.' };
  }
  return { needsVision: false, reason: null };
}

/**
 * Valida e corrige o markdown gerado antes de salvar:
 * - Corrige cabeçalhos malformados (ex.: "## ## Checklist" -> "## Checklist")
 * - Remove "## Checklist da rubrica" quando o trabalho NÃO tem rubrica
 * - Normaliza espaçamento excessivo
 */
export interface MarkdownValidationResult {
  markdown: string;
  fixedHeadings: number;
  removedEmptyRubric: boolean;
  warnings: string[];
}

export function validateAndSanitizeGeneratedMarkdown(
  rawMarkdown: string,
  options: { hasRubric: boolean; isGroup: boolean }
): MarkdownValidationResult {
  let text = String(rawMarkdown || '').replace(/\r\n/g, '\n');
  let fixedHeadings = 0;
  let removedEmptyRubric = false;
  const warnings: string[] = [];

  // 1. Corrigir cabeçalhos duplicados/malformados como "## ## Checklist", "### ## Titulo", "# # Capa"
  text = text.replace(/^(#{1,6})\s+(?:#{1,6}\s+)+(.+)$/gm, (_m, firstHashes: string, title: string) => {
    fixedHeadings += 1;
    return `${firstHashes} ${title.trim()}`;
  });

  // Corrigir cabeçalhos sem espaço após # (ex.: "##Titulo" -> "## Titulo"), ignorando tags/hex
  text = text.replace(/^(#{1,6})([A-Za-zÀ-ÖØ-öø-ÿ0-9])/gm, (_m, hashes: string, ch: string) => {
    fixedHeadings += 1;
    return `${hashes} ${ch}`;
  });

  // 2. Remover seção "Checklist da rubrica" quando o trabalho não tem rubrica
  if (!options.hasRubric) {
    const before = text;
    text = text.replace(
      /\n*#{1,4}\s*Checklist\s+da\s+rubrica[\s\S]*?(?=\n#{1,2}\s+[^\n]+|$)/gi,
      ''
    );
    if (text !== before) {
      removedEmptyRubric = true;
    }
  }

  // 3. Limpar quebras excessivas
  text = text.replace(/\n{4,}/g, '\n\n\n').trim();

  if (fixedHeadings > 0) {
    warnings.push(`${fixedHeadings} cabeçalho(s) Markdown malformado(s) corrigido(s) automaticamente.`);
  }
  if (removedEmptyRubric) {
    warnings.push('Seção "Checklist da rubrica" removida pois o trabalho não possui rubrica no Canvas.');
  }

  return {
    markdown: text,
    fixedHeadings,
    removedEmptyRubric,
    warnings,
  };
}

export interface BuildUnderstandingInput {
  courseId: number;
  courseName: string;
  assignment: AssignmentRecord;
  attachments: ExtractedAttachmentText[];
  manualStatement?: string | null;
  myProject?: string | null;
  previousSubmissionsCount?: number;
  coursePagesCount?: number;
  hasTeacherLessons?: boolean;
}

/**
 * Monta o cartão estruturado "O que entendi" (Etapa 1 obrigatória antes de gerar).
 * Nunca preenche o enunciado a partir de entregas antigas nem de memória.
 */
export function buildUnderstandingSummary(input: BuildUnderstandingInput): UnderstandingSummary {
  const descriptionText = sanitizeHtmlToText(input.assignment.description, 9_000);
  const manualText = String(input.manualStatement || '').trim();
  const readableAtts = input.attachments.filter((a) => a.status !== 'error' && a.status !== 'empty' && a.status !== 'too_large' && a.text.trim().length > 0);
  const combinedStatementText = [
    descriptionText,
    manualText,
    ...readableAtts.map((a) => a.text),
  ]
    .filter(Boolean)
    .join('\n\n');

  const formatInfo = detectAssignmentFormat(input.assignment, combinedStatementText);
  const isGroup = detectIsGroupAssignment(input.assignment, combinedStatementText);
  const questions = detectQuestionsFromText(combinedStatementText);
  const titleDivergence = detectTitleDivergence(
    input.assignment.name,
    input.attachments.map((a) => ({ name: a.name, text: a.text }))
  );

  const attachmentItems: UnderstandingAttachmentItem[] = input.attachments.map((a) => {
    const pages = Math.max(1, a.pages || 1);
    const charsExtracted = typeof a.charsExtracted === 'number' ? a.charsExtracted : a.text.trim().length;
    const isPdf = a.contentType.toLowerCase().includes('pdf') || a.name.toLowerCase().endsWith('.pdf');
    const visionCheck = isPdf
      ? shouldUseVisionForPdf({ pages, extractedChars: charsExtracted, text: a.text })
      : { needsVision: false, reason: null };

    const status: UnderstandingAttachmentItem['status'] =
      a.status || (charsExtracted === 0 ? 'empty' : 'ok');

    return {
      fileId: a.fileId,
      name: a.name,
      contentType: a.contentType,
      pages,
      charsExtracted,
      status,
      needsVision: Boolean(a.needsVision ?? visionCheck.needsVision),
      visionReason: a.visionReason ?? visionCheck.reason,
      error: a.error,
    };
  });

  const hasAttachments = attachmentItems.length > 0;
  const allAttachmentsUnreadable =
    hasAttachments &&
    attachmentItems.every((a) => a.status === 'error' || a.status === 'empty' || a.status === 'too_large');
  const anyAttachmentUnreadable =
    hasAttachments &&
    attachmentItems.some((a) => a.status === 'error' || a.status === 'empty' || a.status === 'too_large');

  // Se o anexo não pôde ser lido (falha, vazio, escaneado sem texto) e o aluno não colou o enunciado manualmente,
  // e o texto do Canvas sozinho é curto/insuficiente (< 150 chars), BLOQUEIA a geração!
  const needsVision = attachmentItems.some((a) => a.needsVision);
  const unreadableAttachments =
    !manualText &&
    ((allAttachmentsUnreadable && descriptionText.length < 200) ||
      (anyAttachmentUnreadable && descriptionText.length < 80));

  const hasNoStatementAtAll =
    !manualText && descriptionText.length < 25 && readableAtts.length === 0;

  let canProceed = true;
  let blockReason: string | null = null;

  if (unreadableAttachments) {
    canProceed = false;
    blockReason =
      'Não foi possível extrair texto do(s) anexo(s) do trabalho (arquivo vazio, escaneado sem texto ou falha de leitura). Cole o enunciado manualmente abaixo para continuar com segurança.';
  } else if (hasNoStatementAtAll) {
    canProceed = false;
    blockReason =
      'O enunciado no Canvas está vazio e não há anexo legível. Cole o enunciado manualmente abaixo — o assistente não vai inventar nem copiar de trabalhos antigos.';
  }

  const sourcesPreview: GenerationSourceRef[] = [];
  if (descriptionText) {
    sourcesPreview.push({
      kind: 'enunciado',
      label: `Enunciado Canvas (${input.assignment.name})`,
      detail: `${descriptionText.length} caracteres`,
    });
  }
  if (manualText) {
    sourcesPreview.push({
      kind: 'enunciado_manual',
      label: 'Enunciado colado manualmente',
      detail: `${manualText.length} caracteres`,
    });
  }
  for (const att of attachmentItems) {
    sourcesPreview.push({
      kind: att.needsVision ? 'visao_pdf' : 'anexo',
      label: att.name,
      detail: `${att.pages} pág. · ${att.charsExtracted} chars${att.needsVision ? ' · Visão Gemini' : ''}`,
    });
  }
  if (input.myProject && input.myProject.trim()) {
    sourcesPreview.push({
      kind: 'meu_projeto',
      label: 'Meu projeto (curso)',
      detail: `${input.myProject.trim().length} caracteres`,
    });
  }
  if ((input.previousSubmissionsCount || 0) > 0) {
    sourcesPreview.push({
      kind: 'entrega_anterior',
      label: `${input.previousSubmissionsCount} entrega(s) anterior(es) (apenas referência de projeto/continuidade)`,
    });
  }
  if ((input.coursePagesCount || 0) > 0) {
    sourcesPreview.push({
      kind: 'pagina_curso',
      label: `${input.coursePagesCount} página(s) do curso`,
    });
  }
  if (input.hasTeacherLessons) {
    sourcesPreview.push({
      kind: 'licoes_professor',
      label: 'Feedbacks / Lições do professor neste curso',
    });
  }

  return {
    assignmentId: input.assignment.canvas_id,
    assignmentName: input.assignment.name,
    courseId: input.courseId,
    courseName: input.courseName,
    submissionTypes: Array.isArray(input.assignment.submission_types) ? input.assignment.submission_types : [],
    detectedFormat: formatInfo.format,
    isHandwritten: formatInfo.isHandwritten,
    handwrittenKeywords: formatInfo.matchedKeywords,
    isGroup,
    dueAt: input.assignment.due_at ? new Date(input.assignment.due_at).toISOString() : null,
    pointsPossible: typeof input.assignment.points_possible === 'number' ? input.assignment.points_possible : null,
    hasRubric: Array.isArray(input.assignment.rubric) && input.assignment.rubric.length > 0,
    attachments: attachmentItems,
    questions,
    titleDivergence,
    unreadableAttachments,
    needsVision,
    canProceed,
    blockReason,
    sourcesPreview,
  };
}

/**
 * Formata o texto do "Modo copiar à mão" em .txt limpo e legível para copiar numa folha.
 */
export function formatHandwrittenCopyTxt(
  markdown: string,
  meta?: { assignmentName?: string; courseName?: string }
): string {
  const header: string[] = [];
  if (meta?.courseName) header.push(`DISCIPLINA: ${meta.courseName}`);
  if (meta?.assignmentName) header.push(`TRABALHO: ${meta.assignmentName}`);
  if (header.length > 0) {
    header.push('MODO: COPIAR A MAO');
    header.push('='.repeat(60));
    header.push('');
  }

  const cleaned = String(markdown || '')
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s+(.+)$/gm, (_m, title: string) => `\n${title.trim().toUpperCase()}\n${'-'.repeat(Math.min(50, title.trim().length))}`)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return `${header.join('\n')}${cleaned}\n`;
}
