import { formatSaoPauloDateTime, normalizeText } from '../canvasUtils';
import {
  CONTEXT_STOP_WORDS,
  DEFAULT_MAX_CONTEXT_CHARS,
  LONG_CONTEXT_THRESHOLD_CHARS,
  type BuildContextInput,
  type BuiltDeliverableContext,
  type ExtractedCodeFile,
  type GenerationSourceRef,
} from './types';
import { sanitizeHtmlToText, wrapUntrustedData } from './deliverableWorkflow';
import {
  assignmentExpectsCode,
  detectAssignmentFormat,
  detectIsGroupAssignment,
  detectQuestionsFromText,
} from './understanding';

// ---- Montagem determinística do contexto para a IA ----

function extractSearchKeywords(text: string): string[] {
  const norm = normalizeText(text);
  const tokens = norm
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !CONTEXT_STOP_WORDS.has(t));
  const freq = new Map<string, number>();
  for (const t of tokens) freq.set(t, (freq.get(t) || 0) + 1);
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 18)
    .map(([word]) => word);
}

function scoreTextRelevance(haystack: string, keywords: string[]): number {
  if (keywords.length === 0) return 0;
  const norm = normalizeText(haystack);
  let score = 0;
  for (const kw of keywords) {
    if (norm.includes(kw)) score += 1;
  }
  return score;
}


/**
 * Monta o contexto completo e seguro (anti prompt-injection) com ISOLAMENTO ESTRITO
 * do trabalho atual. Entregas anteriores entram SOMENTE como referência claramente rotulada.
 */
export function buildDeliverableContext(input: BuildContextInput): BuiltDeliverableContext {
  const maxChars = input.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS;
  const descriptionText = sanitizeHtmlToText(input.assignment.description, 9_000);
  const manualStatement = String(input.manualStatement || '').trim().slice(0, 14_000);
  const rubricLines = (input.assignment.rubric || []).map(
    (r, idx) =>
      `${idx + 1}. ${r.description} (${r.points} pts)${r.long_description ? ` — ${sanitizeHtmlToText(r.long_description, 400)}` : ''}`
  );
  const hasRubric = rubricLines.length > 0;

  const validAttachments = (input.assignmentAttachments || []).filter((a) => a.text && a.text.trim().length > 0);
  const combinedCurrentStatement = [
    descriptionText,
    manualStatement,
    ...validAttachments.map((a) => a.text),
  ]
    .filter(Boolean)
    .join('\n\n');

  const formatInfo = detectAssignmentFormat(input.assignment, combinedCurrentStatement);
  const isHandwritten = typeof input.isHandwritten === 'boolean' ? input.isHandwritten : formatInfo.isHandwritten;
  const isGroup =
    typeof input.isGroup === 'boolean'
      ? input.isGroup
      : detectIsGroupAssignment(input.assignment, combinedCurrentStatement);
  const detectedQuestions = input.detectedQuestions ?? detectQuestionsFromText(combinedCurrentStatement);

  const keywords = extractSearchKeywords(
    `${input.assignment.name} ${combinedCurrentStatement.slice(0, 4000)} ${rubricLines.join(' ')}`
  );

  const sections: string[] = [];
  const usedSources: GenerationSourceRef[] = [];

  // 1. Metadados do trabalho ATUAL (com ID explícito para isolamento)
  const metaLines = [
    `ID Canvas do Trabalho Atual: ${input.assignment.canvas_id}`,
    `Disciplina: ${input.courseName}`,
    `Título do Trabalho Atual: ${input.assignment.name}`,
    `Tipo detectado: ${input.assignment.assignment_kind === 'multi_part' ? 'Projeto multi-parte' : 'Entrega única (one-shot)'}`,
    `Formato da entrega: ${isHandwritten ? 'MANUSCRITO (copiar à mão e digitalizar)' : formatInfo.format}`,
    `Modalidade: ${isGroup ? 'Em grupo' : 'Individual'}`,
    `Prazo: ${formatSaoPauloDateTime(input.assignment.due_at)}`,
    `Pontos possíveis: ${input.assignment.points_possible ?? 'Não informado'}`,
    `Tipos de submissão aceitos: ${(input.assignment.submission_types || []).join(', ') || 'Não informado'}`,
    `Possui rubrica no Canvas: ${hasRubric ? 'Sim' : 'Não'}`,
  ];
  if (detectedQuestions.questionNumbers.length > 0) {
    metaLines.push(
      `Questões numeradas detectadas: ${detectedQuestions.questionNumbers.length} (números: ${detectedQuestions.questionNumbers.join(', ')} | fechadas: ${detectedQuestions.closed}, abertas: ${detectedQuestions.open}, outras/grades: ${detectedQuestions.other})`
    );
  }
  if (input.studentName) metaLines.push(`Aluno: ${input.studentName}`);
  // Regra estrita: incluir integrantes SOMENTE se o trabalho for em grupo!
  if (isGroup && input.groupMembers && input.groupMembers.length > 0) {
    metaLines.push(`Integrantes do grupo: ${input.groupMembers.join(', ')}`);
  }
  sections.push(wrapUntrustedData('METADADOS_TRABALHO_ATUAL', metaLines.join('\n')));

  // 2. Enunciado do trabalho ATUAL e rubrica (fonte primária e soberana)
  const enunciadoHeader = `[TRABALHO ATUAL #${input.assignment.canvas_id}: ${input.assignment.name}]\n`;
  if (descriptionText) {
    usedSources.push({
      kind: 'enunciado',
      label: `Enunciado Canvas (${input.assignment.name})`,
      detail: `${descriptionText.length} chars`,
    });
  }
  sections.push(
    wrapUntrustedData(
      'ENUNCIADO',
      `${enunciadoHeader}${descriptionText || 'Sem descrição cadastrada no Canvas.'}`
    )
  );

  if (manualStatement) {
    usedSources.push({
      kind: 'enunciado_manual',
      label: 'Enunciado colado manualmente pelo aluno',
      detail: `${manualStatement.length} chars`,
    });
    sections.push(
      wrapUntrustedData(
        'ENUNCIADO_COLADO_PELO_ALUNO',
        `${enunciadoHeader}${manualStatement}`
      )
    );
  }

  if (hasRubric) {
    sections.push(wrapUntrustedData('RUBRICA', rubricLines.join('\n')));
  }

  // 3. Anexos DO TRABALHO ATUAL (limite generoso para listas com muitas questões)
  if (validAttachments.length > 0) {
    const attBlocks = validAttachments.slice(0, 4).map((att) => {
      const snippet = att.text.slice(0, 14_000);
      usedSources.push({
        kind: att.needsVision ? 'visao_pdf' : 'anexo',
        label: att.name,
        detail: `${att.pages || 1} pág. · ${att.text.length} chars${att.needsVision ? ' · Visão' : ''}`,
      });
      return `Arquivo do trabalho atual (#${input.assignment.canvas_id}): ${att.name} (${att.contentType}${att.pages ? `, ${att.pages} pág.` : ''})\n${snippet}`;
    });
    sections.push(wrapUntrustedData('ANEXOS_DO_TRABALHO', attBlocks.join('\n\n---\n\n')));
  }

  if ((input.visionPagesUsed || 0) > 0) {
    usedSources.push({
      kind: 'visao_pdf',
      label: `Leitura visual (Gemini Vision)`,
      detail: `${input.visionPagesUsed} página(s) renderizada(s)`,
    });
  }

  // 3b. Repositórios públicos do GitHub referenciados no enunciado/anexos/orientações
  if (Array.isArray(input.publicRepos) && input.publicRepos.length > 0) {
    const repoBlocks: string[] = [];
    for (const repo of input.publicRepos) {
      const repoLabel = repo.subpath
        ? `${repo.owner}/${repo.repo}/${repo.subpath}`
        : `${repo.owner}/${repo.repo}`;
      if (repo.status === 'error') {
        usedSources.push({
          kind: 'repositorio_publico',
          label: `GitHub: ${repoLabel}`,
          detail: `Erro: ${repo.error || 'indisponível'}`,
        });
        repoBlocks.push(
          `Repositório referenciado: ${repo.url}\nStatus: Não foi possível consultar (${repo.error || 'erro desconhecido'}).`
        );
        continue;
      }

      usedSources.push({
        kind: 'repositorio_publico',
        label: `GitHub: ${repoLabel}`,
        detail: `${repo.files.length} arquivo(s) lido(s)`,
      });

      const lines: string[] = [
        `Repositório público consultado: ${repo.url}`,
        ...(repo.filesList.length > 0
          ? [`Estrutura encontrada (${repo.filesList.length} item(ns)):\n${repo.filesList.map((p) => `- ${p}`).join('\n')}`]
          : []),
      ];

      for (const f of repo.files) {
        lines.push(`\n--- Arquivo: ${f.path} (${f.size} bytes${f.truncated ? ', truncado' : ''}) ---\n${f.content}`);
      }

      repoBlocks.push(lines.join('\n'));
    }

    if (repoBlocks.length > 0) {
      sections.push(
        wrapUntrustedData(
          'REPOSITORIOS_PUBLICOS_GITHUB',
          repoBlocks.join('\n\n====================================\n\n')
        )
      );
    }
  }

  // 4. "Meu projeto" do curso (para perguntas do tipo "considerando o seu projeto")
  if (input.myProject && input.myProject.trim()) {
    const projText = input.myProject.trim().slice(0, 5_000);
    usedSources.push({
      kind: 'meu_projeto',
      label: 'Campo "Meu projeto" do curso',
      detail: `${projText.length} chars`,
    });
    sections.push(
      wrapUntrustedData(
        'MEU_PROJETO_DO_CURSO',
        `Descrição oficial do projeto do aluno neste curso (use SOMENTE quando a questão perguntar sobre o projeto do aluno):\n${projText}`
      )
    );
  }

  // 5. Parte anterior aprovada (se projeto multi-parte)
  if (input.previousPartApproved) {
    const prev = input.previousPartApproved;
    const prevComments = (prev.comments || [])
      .map((c) => `${c.author_name || 'Professor'}: ${sanitizeHtmlToText(c.comment, 500)}`)
      .filter(Boolean);
    const prevLines = [
      `Parte anterior aprovada (APENAS referência de continuidade): ${prev.name}`,
      `Nota: ${prev.score ?? prev.grade ?? 'Não informada'}${prev.points_possible ? ` / ${prev.points_possible}` : ''}`,
      prevComments.length > 0 ? `Feedback do professor:\n${prevComments.join('\n')}` : '',
      prev.approved_markdown
        ? `Texto aprovado da parte anterior:\n${prev.approved_markdown.slice(0, 6_000)}`
        : '',
    ].filter(Boolean);
    usedSources.push({
      kind: 'entrega_anterior',
      label: `Parte anterior aprovada: ${prev.name}`,
    });
    sections.push(wrapUntrustedData('PARTE_ANTERIOR_APROVADA', prevLines.join('\n\n')));
  }

  // 6. Lições do professor do curso
  if (input.teacherLessons) {
    const l = input.teacherLessons;
    const lessonLines: string[] = [];
    if (l.recurring_issues.length > 0) {
      lessonLines.push(`Erros recorrentes / pontos descontados:\n- ${l.recurring_issues.slice(0, 8).join('\n- ')}`);
    }
    if (l.charged_points.length > 0) {
      lessonLines.push(`O que o professor costuma cobrar:\n- ${l.charged_points.slice(0, 8).join('\n- ')}`);
    }
    if (l.strengths.length > 0) {
      lessonLines.push(`O que rendeu nota alta:\n- ${l.strengths.slice(0, 6).join('\n- ')}`);
    }
    if (lessonLines.length > 0) {
      usedSources.push({
        kind: 'licoes_professor',
        label: 'Feedback / Lições do professor',
        detail: `${l.recurring_issues.length} alerta(s)`,
      });
      sections.push(wrapUntrustedData('LICOES_DO_PROFESSOR', lessonLines.join('\n\n')));
    }
  }

  // 7. Materiais relevantes do curso (top N páginas e arquivos ranqueados por relevância)
  const rankedPages = (input.coursePages || [])
    .map((p) => {
      const cleanBody = sanitizeHtmlToText(p.body, 2_500);
      const score = scoreTextRelevance(`${p.title} ${cleanBody}`, keywords);
      return { title: p.title, body: cleanBody, score };
    })
    .filter((p) => p.body.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const rankedFiles = (input.courseFiles || [])
    .map((f) => {
      const score = scoreTextRelevance(`${f.display_name} ${f.origin_path || ''} ${f.extracted_text || ''}`, keywords);
      return { ...f, score };
    })
    .filter((f) => f.score > 0 || Boolean(f.extracted_text))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const materialChunks: string[] = [];
  for (const p of rankedPages) {
    materialChunks.push(`[Página] ${p.title}\n${p.body.slice(0, 1_800)}`);
    usedSources.push({ kind: 'pagina_curso', label: p.title });
  }
  for (const f of rankedFiles) {
    materialChunks.push(
      `[Arquivo] ${f.display_name} (${f.origin_path || 'Raiz'})${f.extracted_text ? `\n${f.extracted_text.slice(0, 1_800)}` : ''}`
    );
    usedSources.push({ kind: 'arquivo_curso', label: f.display_name, detail: f.origin_path || 'Raiz' });
  }
  if (materialChunks.length > 0) {
    sections.push(wrapUntrustedData('MATERIAIS_RELEVANTES_DO_CURSO', materialChunks.join('\n\n---\n\n')));
  }

  // 8. Entregas anteriores do usuário no curso (ISOLAMENTO: somente referência de continuidade/projeto, nunca enunciado!)
  // Filtra estritamente para nunca incluir o próprio trabalho atual nem enunciados alheios como tarefa.
  const prevSubs = (input.previousSubmissions || [])
    .filter((s) => s.assignment_id !== input.assignment.canvas_id)
    .slice(0, 3);
  if (prevSubs.length > 0) {
    const subBlocks = prevSubs.map((s) => {
      const dateStr = s.submitted_at ? formatSaoPauloDateTime(s.submitted_at) : 'data não informada';
      usedSources.push({
        kind: 'entrega_anterior',
        label: s.name,
        detail: dateStr,
      });
      const parts: string[] = [
        `[REFERÊNCIA DE ENTREGA ANTERIOR — NÃO É O ENUNCIADO ATUAL] Trabalho: "${s.name}" | Data: ${dateStr} | Nota: ${s.score ?? s.grade ?? '—'}${s.points_possible ? `/${s.points_possible}` : ''}`,
      ];
      if (s.submitted_text) {
        parts.push(`Trecho entregue pelo aluno:\n${sanitizeHtmlToText(s.submitted_text, 1_800)}`);
      }
      if (s.attachments_text && s.attachments_text.length > 0) {
        for (const att of s.attachments_text.slice(0, 2)) {
          parts.push(`Anexo enviado pelo aluno (${att.name}):\n${att.text.slice(0, 1_800)}`);
        }
      }
      if (s.comments && s.comments.length > 0) {
        const cmts = s.comments
          .map((c) => `${c.author_name || 'Professor'}: ${sanitizeHtmlToText(c.comment, 300)}`)
          .filter(Boolean);
        if (cmts.length > 0) parts.push(`Comentários:\n${cmts.join('\n')}`);
      }
      return parts.join('\n');
    });
    sections.push(
      wrapUntrustedData(
        'ENTREGAS_ANTERIORES_DO_ALUNO_APENAS_REFERENCIA',
        `AVISO: Os textos abaixo são de OUTROS trabalhos já entregues anteriormente. Use APENAS como referência de continuidade ou quando o enunciado atual perguntar "considerando o seu projeto" (citando nome e data). NUNCA substitua nem altere o enunciado do trabalho atual (#${input.assignment.canvas_id}: ${input.assignment.name}).\n\n${subBlocks.join('\n\n---\n\n')}`
      )
    );
  }

  // Truncamento global respeitando maxChars
  let combined = sections.join('\n\n');
  if (combined.length > maxChars) {
    combined = `${combined.slice(0, maxChars)}\n\n[... contexto adicional truncado pelo limite de segurança ...]`;
  }

  return {
    assignmentId: input.assignment.canvas_id,
    assignmentName: input.assignment.name,
    promptDataBlock: combined,
    totalChars: combined.length,
    preferLongContextModel: combined.length >= LONG_CONTEXT_THRESHOLD_CHARS,
    includedMaterialsCount: materialChunks.length,
    includedPreviousCount: prevSubs.length,
    expectsCode: assignmentExpectsCode(input.assignment),
    hasRubric,
    isHandwritten,
    isGroup,
    detectedQuestions,
    usedSources,
  };
}

/**
 * Extrai blocos de código marcados com `### Arquivo: caminho/arquivo.ext` (ou `**Arquivo: ...**`)
 * para gerar um `.zip` organizado em entregas com código.
 */
export function extractCodeFilesFromMarkdown(markdown: string): ExtractedCodeFile[] {
  const files: ExtractedCodeFile[] = [];
  const regex =
    /(?:^|\n)(?:#{2,4}\s*(?:Arquivo|File)\s*:\s*`?([^\n`]+)`?|\*\*(?:Arquivo|File)\s*:\s*`?([^\n`*]+)`?\*\*)\s*\n+```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/gi;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const rawPath = (match[1] || match[2] || '').trim();
    const language = (match[3] || 'txt').trim();
    const content = match[4] ?? '';
    const safePath = rawPath
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .split('/')
      .filter((seg) => seg && seg !== '.' && seg !== '..')
      .join('/');
    if (safePath) {
      files.push({ path: safePath, language, content });
    }
  }
  return files;
}
