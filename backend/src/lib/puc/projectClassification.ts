import { classifyDeliveryStatus, normalizeText } from '../canvasUtils';
import {
  normalizeDeliverableStatus,
  type AssignmentClassificationResult,
  type AssignmentRecord,
  type CourseLessonSummary,
  type DeliverableStatus,
  type MultiPartProjectSpec,
  type PartTimelineState,
  type ProjectPartSpec,
  type RubricCriterionData,
} from './types';
import { sanitizeHtmlToText } from './deliverableWorkflow';

// ---- Classificação multi_part vs one_shot ----

const SEQUENCE_REGEX =
  /\b(parte|etapa|fase|sprint|marco|entrega\s+parcial|entrega|modulo|módulo|estagio|estágio|versao|versão|iteracao|iteração|passo|bloco)\s*(?:n[º°o.]?\s*)?(\d+|[ivx]{1,4})\b/i;

const FINAL_SEQUENCE_REGEX =
  /\b(parte|etapa|fase|sprint|marco|entrega|modulo|módulo|estagio|estágio|versao|versão|iteracao|iteração|passo|bloco)\s*(?:[-–—:]\s*)?(final|conclusao|conclusão|encerramento)\b|\b(ultima|última|ultimo|último)\s+(parte|etapa|fase|sprint|marco|entrega|modulo|módulo|estagio|estágio|versao|versão|iteracao|iteração|passo|bloco)\b/i;

const COMPACT_PART_REGEX =
  /\(\s*p(\d{1,2})\s*\)|\b(tp\d*|trabalho\s+pratico|projeto)\s*[-–—:]+\s*\(?p(\d{1,2})\)?/i;

const FINAL_PART_ORDER = 9999;

function romanToNumber(token: string): number | null {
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

export interface ParsedSequenceInfo {
  matched: boolean;
  keyword: string | null;
  partNumber: number | null;
  isFinal?: boolean;
  stem: string;
}

export function parseAssignmentSequence(name: string): ParsedSequenceInfo {
  const raw = String(name || '').trim();
  const norm = normalizeText(raw);
  const m = norm.match(SEQUENCE_REGEX);
  if (m) {
    const keyword = m[1].replace(/\s+/g, ' ');
    const numToken = m[2];
    const partNumber = /^\d+$/.test(numToken) ? Number(numToken) : romanToNumber(numToken);
    const stem = norm
      .replace(SEQUENCE_REGEX, ' ')
      .replace(/[-–—:|()[\]/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      matched: partNumber !== null && partNumber > 0,
      keyword,
      partNumber,
      isFinal: false,
      stem,
    };
  }

  const fm = norm.match(FINAL_SEQUENCE_REGEX);
  if (fm) {
    const keyword = (fm[1] || fm[4] || '').replace(/\s+/g, ' ').trim();
    const stem = norm
      .replace(FINAL_SEQUENCE_REGEX, ' ')
      .replace(/[-–—:|()[\]/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      matched: Boolean(keyword),
      keyword: keyword || null,
      partNumber: FINAL_PART_ORDER,
      isFinal: true,
      stem,
    };
  }

  const cm = norm.match(COMPACT_PART_REGEX);
  if (cm) {
    const numToken = cm[1] || cm[3];
    const partNumber = numToken ? Number(numToken) : null;
    const prefixMatch = norm.match(/^([a-z0-9]+(?:\s+[a-z0-9]+)?)\s*[-–—:]/);
    const stem = (cm[2] || prefixMatch?.[1] || norm.replace(COMPACT_PART_REGEX, ' '))
      .replace(/[-–—:|()[\]/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      matched: partNumber !== null && partNumber > 0,
      keyword: 'p',
      partNumber,
      isFinal: false,
      stem,
    };
  }

  return { matched: false, keyword: null, partNumber: null, isFinal: false, stem: norm };
}

function submissionTypesSignature(types?: string[]): string {
  if (!Array.isArray(types) || types.length === 0) return 'default';
  return [...types].map((t) => String(t).toLowerCase()).sort().join(',');
}

function buildSuggestedSchedule(dueAt: Date | null, prevDueAt: Date | null): {
  suggested_start_at: Date | null;
  suggested_review_at: Date | null;
} {
  if (!dueAt || Number.isNaN(dueAt.getTime())) {
    return { suggested_start_at: null, suggested_review_at: null };
  }
  const DAY_MS = 24 * 60 * 60 * 1000;
  const reviewAt = new Date(dueAt.getTime() - 1 * DAY_MS);
  let startAt = new Date(dueAt.getTime() - 5 * DAY_MS);
  if (prevDueAt && !Number.isNaN(prevDueAt.getTime()) && prevDueAt.getTime() > startAt.getTime()) {
    startAt = new Date(Math.min(prevDueAt.getTime() + DAY_MS, reviewAt.getTime()));
  }
  return { suggested_start_at: startAt, suggested_review_at: reviewAt };
}

function toSafeDate(val: Date | string | null | undefined): Date | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

function slugifyProjectKey(courseId: number, raw: string): string {
  const clean = normalizeText(raw)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `proj-${courseId}-${clean || 'sequencia'}`;
}

/**
 * Classifica os trabalhos de um curso em `multi_part` vs `one_shot`.
 * - Preserva overrides manuais (`assignment_kind_manual === true`).
 * - Aplica heurística: títulos sequenciais ("Parte 1", "Etapa 2", "Fase 3", "Entrega parcial")
 *   + `group_category_id` ou `submission_types` semelhantes + prazos escalonados (ou numeração sequencial).
 * - Trabalhos sem correspondência são `one_shot`.
 */
export function classifyAssignmentsForCourse(
  courseId: number,
  courseName: string,
  assignments: AssignmentRecord[],
  existingProjects: MultiPartProjectSpec[] = []
): AssignmentClassificationResult {
  const classifications: AssignmentClassificationResult['classifications'] = new Map();
  const projects: MultiPartProjectSpec[] = [];

  // 1. Separar overrides manuais que já pertencem a projetos manuais ou marcados como one_shot
  const manualOneShotIds = new Set<number>();
  const manualProjectGroups = new Map<string, AssignmentRecord[]>();

  for (const a of assignments) {
    if (a.assignment_kind_manual) {
      if (a.assignment_kind === 'one_shot') {
        manualOneShotIds.add(a.canvas_id);
        classifications.set(a.canvas_id, {
          assignment_kind: 'one_shot',
          project_id: null,
          part_order: null,
          depends_on: null,
        });
      } else if (a.assignment_kind === 'multi_part') {
        const pid = a.project_id || `proj-${courseId}-manual`;
        const list = manualProjectGroups.get(pid) || [];
        list.push(a);
        manualProjectGroups.set(pid, list);
      }
    }
  }

  // Reconstituir projetos manuais
  const existingProjectTitleMap = new Map(existingProjects.map((p) => [p.project_id, p.title]));
  for (const [pid, items] of manualProjectGroups.entries()) {
    const sorted = [...items].sort((x, y) => {
      const sx = parseAssignmentSequence(x.name).partNumber ?? 999;
      const sy = parseAssignmentSequence(y.name).partNumber ?? 999;
      if (sx !== sy) return sx - sy;
      const dx = toSafeDate(x.due_at)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const dy = toSafeDate(y.due_at)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return dx - dy;
    });

    const parts: ProjectPartSpec[] = sorted.map((item, idx) => {
      const prev = idx > 0 ? sorted[idx - 1] : null;
      const due = toSafeDate(item.due_at);
      const prevDue = prev ? toSafeDate(prev.due_at) : null;
      const { suggested_start_at, suggested_review_at } = buildSuggestedSchedule(due, prevDue);
      classifications.set(item.canvas_id, {
        assignment_kind: 'multi_part',
        project_id: pid,
        part_order: idx + 1,
        depends_on: prev ? prev.canvas_id : null,
      });
      return {
        assignment_id: item.canvas_id,
        name: item.name,
        order: idx + 1,
        depends_on: prev ? prev.canvas_id : null,
        due_at: due,
        suggested_start_at,
        suggested_review_at,
      };
    });

    projects.push({
      project_id: pid,
      course_id: courseId,
      course_name: courseName,
      title: existingProjectTitleMap.get(pid) || `Projeto ${courseName}`,
      manual: true,
      parts,
    });
  }

  // 2. Heurística para os demais trabalhos (não manuais)
  const candidates = assignments.filter(
    (a) => !manualOneShotIds.has(a.canvas_id) && !classifications.has(a.canvas_id)
  );

  // Agrupar candidatos com padrão sequencial por (group_category_id || stem + submissionTypes)
  const buckets = new Map<string, Array<{ assignment: AssignmentRecord; seq: ParsedSequenceInfo }>>();

  for (const a of candidates) {
    const seq = parseAssignmentSequence(a.name);
    const hasGroupCat = typeof a.group_category_id === 'number' && a.group_category_id > 0;
    if (!seq.matched && !hasGroupCat) {
      continue;
    }

    const subSig = submissionTypesSignature(a.submission_types);
    const bucketKey = hasGroupCat
      ? `gcat:${a.group_category_id}`
      : `stem:${seq.stem || seq.keyword || 'seq'}|sub:${subSig}`;

    const arr = buckets.get(bucketKey) || [];
    arr.push({ assignment: a, seq });
    buckets.set(bucketKey, arr);
  }

  // Mesclar partes individuais (sem group_category_id) que compartilham o mesmo prefixo/stem ou keyword de um projeto em grupo
  // Ex.: "TP - (P5) Avaliação com heurísticas de Nielsen (individual)" entra no mesmo projeto de "TP - (P1..P6)"
  // Ex.: "Sprint Final" entra no mesmo projeto de "Sprint 1..4"
  const gcatBuckets = [...buckets.entries()].filter(([k, list]) => k.startsWith('gcat:') && list.length >= 2);
  if (gcatBuckets.length > 0) {
    for (const [key, entries] of [...buckets.entries()]) {
      if (key.startsWith('gcat:')) continue;
      for (const entry of entries) {
        if (!entry.seq.matched) continue;
        let targetGcat = entry.seq.stem
          ? gcatBuckets.find(([, gEntries]) =>
              gEntries.some((g) => g.seq.matched && g.seq.stem && g.seq.stem === entry.seq.stem)
            )
          : undefined;

        if (!targetGcat && entry.seq.keyword) {
          const matchingByKeyword = gcatBuckets.filter(([, gEntries]) =>
            gEntries.some((g) => g.seq.matched && g.seq.keyword === entry.seq.keyword)
          );
          if (matchingByKeyword.length === 1) {
            targetGcat = matchingByKeyword[0];
          }
        }

        if (targetGcat) {
          targetGcat[1].push(entry);
          const remaining = (buckets.get(key) || []).filter((e) => e !== entry);
          if (remaining.length === 0) buckets.delete(key);
          else buckets.set(key, remaining);
        }
      }
    }
  }

  // Mesclar buckets unitários com padrão sequencial (ex.: "Sprint Final" com submission_types ou subtítulo diferente)
  // em um bucket multi-parte compatível (mesmo stem ou mesma keyword inequívoca no curso)
  const multiItemBuckets = [...buckets.entries()].filter(([, list]) => list.length >= 2);
  if (multiItemBuckets.length > 0) {
    for (const [key, entries] of [...buckets.entries()]) {
      if (entries.length !== 1) continue;
      const entry = entries[0];
      if (!entry.seq.matched) continue;

      let targetBucket = entry.seq.stem
        ? multiItemBuckets.find(
            ([mKey, mEntries]) =>
              mKey !== key &&
              mEntries.some((m) => m.seq.matched && m.seq.stem && m.seq.stem === entry.seq.stem)
          )
        : undefined;

      if (!targetBucket && entry.seq.keyword) {
        const matchingByKeyword = multiItemBuckets.filter(
          ([mKey, mEntries]) =>
            mKey !== key &&
            mEntries.some((m) => m.seq.matched && m.seq.keyword === entry.seq.keyword)
        );
        if (matchingByKeyword.length === 1) {
          targetBucket = matchingByKeyword[0];
        }
      }

      if (targetBucket) {
        targetBucket[1].push(entry);
        buckets.delete(key);
      }
    }
  }

  for (const [bucketKey, entries] of buckets.entries()) {
    if (entries.length < 2) continue;

    // Verificar se há sequência numérica distinta ou prazos escalonados
    const seqMatchesCount = entries.filter((e) => e.seq.matched).length;
    const dueTimestamps = entries
      .map((e) => toSafeDate(e.assignment.due_at)?.getTime())
      .filter((t): t is number => typeof t === 'number');
    const uniqueDues = new Set(dueTimestamps).size;
    const hasEscalatedDues = dueTimestamps.length >= 2 && uniqueDues >= 2;
    const hasGroupCat = bucketKey.startsWith('gcat:');

    const isMultiPart =
      seqMatchesCount >= 2 || (hasGroupCat && (seqMatchesCount >= 1 || hasEscalatedDues));

    if (!isMultiPart) continue;

    const sorted = [...entries].sort((x, y) => {
      const nx = x.seq.partNumber ?? 999;
      const ny = y.seq.partNumber ?? 999;
      if (nx !== ny) return nx - ny;
      const dx = toSafeDate(x.assignment.due_at)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const dy = toSafeDate(y.assignment.due_at)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      if (dx !== dy) return dx - dy;
      return x.assignment.canvas_id - y.assignment.canvas_id;
    });

    const representativeStem =
      sorted.find((e) => e.seq.stem.length >= 3)?.seq.stem ||
      sorted[0].assignment.name
        .replace(SEQUENCE_REGEX, '')
        .replace(FINAL_SEQUENCE_REGEX, '')
        .replace(/[-–—:|]+$/g, '')
        .trim() ||
      courseName;

    const displayTitle =
      representativeStem.length >= 3
        ? representativeStem.charAt(0).toUpperCase() + representativeStem.slice(1)
        : `Projeto ${courseName}`;

    const projectId = slugifyProjectKey(courseId, representativeStem || bucketKey);

    const parts: ProjectPartSpec[] = sorted.map((entry, idx) => {
      const prev = idx > 0 ? sorted[idx - 1].assignment : null;
      const due = toSafeDate(entry.assignment.due_at);
      const prevDue = prev ? toSafeDate(prev.due_at) : null;
      const { suggested_start_at, suggested_review_at } = buildSuggestedSchedule(due, prevDue);

      classifications.set(entry.assignment.canvas_id, {
        assignment_kind: 'multi_part',
        project_id: projectId,
        part_order: idx + 1,
        depends_on: prev ? prev.canvas_id : null,
      });

      return {
        assignment_id: entry.assignment.canvas_id,
        name: entry.assignment.name,
        order: idx + 1,
        depends_on: prev ? prev.canvas_id : null,
        due_at: due,
        suggested_start_at,
        suggested_review_at,
      };
    });

    projects.push({
      project_id: projectId,
      course_id: courseId,
      course_name: courseName,
      title: displayTitle,
      manual: false,
      parts,
    });
  }

  // 3. Tudo que não foi classificado como multi_part vira one_shot
  for (const a of assignments) {
    if (!classifications.has(a.canvas_id)) {
      classifications.set(a.canvas_id, {
        assignment_kind: 'one_shot',
        project_id: null,
        part_order: null,
        depends_on: null,
      });
    }
  }

  return { classifications, projects };
}

// ---- Timeline e gate de dependência entre partes ----

export interface ComputePartTimelineInput {
  assignment: AssignmentRecord;
  dependsOnAssignment?: AssignmentRecord | null;
  deliverableStatus?: DeliverableStatus | null;
  now?: Date;
}

export function isAssignmentGraded(assignment: AssignmentRecord | null | undefined, now = new Date()): boolean {
  if (!assignment) return false;
  return classifyDeliveryStatus(assignment, now) === 'corrigido';
}

/**
 * Calcula o estado na linha do tempo de uma parte de projeto multi-parte.
 * Regra rígida: se `dependsOnAssignment` existe e ainda NÃO está corrigida,
 * a parte atual permanece `bloqueada` (não pode gerar entrega).
 */
export function computePartTimelineState(input: ComputePartTimelineInput): PartTimelineState {
  const now = input.now ?? new Date();
  const deliveryStatus = classifyDeliveryStatus(input.assignment, now);

  if (deliveryStatus === 'corrigido') return 'corrigida';
  if (deliveryStatus === 'entregue') {
    // Se já foi enviada no Canvas mas ainda não tem nota/correção
    return input.assignment.submitted_at ? 'aguardando_correcao' : 'enviada_por_mim';
  }

  // Gate rígido de dependência: não libera antes da correção da parte anterior no Canvas
  // ("Entrega gerada" no assistente NUNCA libera a parte seguinte!)
  if (input.dependsOnAssignment && !isAssignmentGraded(input.dependsOnAssignment, now)) {
    return 'bloqueada';
  }

  const normDeliv = input.deliverableStatus ? normalizeDeliverableStatus(input.deliverableStatus) : null;
  if (normDeliv === 'entrega_gerada') {
    return 'entrega_gerada';
  }
  if (normDeliv === 'rascunho' || normDeliv === 'revisada_por_mim' || normDeliv === 'validada') {
    return 'em_revisao';
  }

  return 'liberada';
}

export function canGenerateForPart(input: ComputePartTimelineInput): {
  allowed: boolean;
  state: PartTimelineState;
  reason?: string;
} {
  const state = computePartTimelineState(input);
  if (state === 'bloqueada') {
    const depName = input.dependsOnAssignment?.name || 'parte anterior';
    return {
      allowed: false,
      state,
      reason: `Bloqueada: aguarde a correção de "${depName}" no Canvas antes de gerar esta parte.`,
    };
  }
  return { allowed: true, state };
}

// ---- Detecção de correção no sync (para Web Push de multi-parte) ----

export interface GradedPartNotification {
  courseId: number;
  courseName: string;
  projectId: string;
  projectTitle: string;
  gradedAssignmentId: number;
  gradedAssignmentName: string;
  nextAssignmentId: number;
  nextAssignmentName: string;
  title: string;
  body: string;
}

/**
 * Detecta se um trabalho recém-corrigido no sync faz parte de um projeto multi-parte
 * e desbloqueia a próxima parte. Trabalhos `one_shot` retornam null (sem notificação de próxima parte).
 */
export function detectGradedPartUnlock(params: {
  prevDoc: Partial<AssignmentRecord> | null | undefined;
  nextDoc: AssignmentRecord;
  project: MultiPartProjectSpec | null | undefined;
  now?: Date;
}): GradedPartNotification | null {
  const { prevDoc, nextDoc, project } = params;
  const now = params.now ?? new Date();

  if (!project || nextDoc.assignment_kind !== 'multi_part') return null;

  const wasGraded = prevDoc ? isAssignmentGraded(prevDoc as AssignmentRecord, now) : false;
  const isNowGraded = isAssignmentGraded(nextDoc, now);
  if (wasGraded || !isNowGraded) return null;

  const nextPart = project.parts.find((p) => p.depends_on === nextDoc.canvas_id);
  if (!nextPart) return null;

  const scoreLabel =
    typeof nextDoc.score === 'number' && typeof nextDoc.points_possible === 'number'
      ? ` (${nextDoc.score}/${nextDoc.points_possible})`
      : nextDoc.grade
        ? ` (${nextDoc.grade})`
        : '';

  return {
    courseId: project.course_id,
    courseName: project.course_name,
    projectId: project.project_id,
    projectTitle: project.title,
    gradedAssignmentId: nextDoc.canvas_id,
    gradedAssignmentName: nextDoc.name,
    nextAssignmentId: nextPart.assignment_id,
    nextAssignmentName: nextPart.name,
    title: `${nextDoc.name} corrigida: gerar entrega da ${nextPart.name}?`,
    body: `${project.course_name}${scoreLabel} — feedback sincronizado. Abra o Assistente para gerar a próxima parte.`,
  };
}

// ---- Extração determinística de "Lições do professor" por curso ----

export function extractCourseLessonsFromAssignments(
  courseId: number,
  courseName: string,
  assignments: AssignmentRecord[],
  now = new Date()
): CourseLessonSummary {
  const chargedPoints: string[] = [];
  const recurringIssues: string[] = [];
  const strengths: string[] = [];
  const rawNotes: string[] = [];

  const issueKeywords = /\b(falt|erro|corrig|melhor|ausent|incomplet|atenc|atenç|precis|nao |não |sem |frac|revis|abnt|citac|citaç|referenc|referênc|justific)/i;
  const strengthKeywords = /\b(otim|ótim|excelent|parab|parabéns|bom|boa|muito bem|completo|bem estrutur|corret|atendeu)/i;

  for (const a of assignments) {
    if (!isAssignmentGraded(a, now)) continue;

    // 1. Comentários da submissão
    const comments = Array.isArray(a.submission_comments) ? a.submission_comments : [];
    for (const c of comments) {
      const txt = sanitizeHtmlToText(c.comment, 500);
      if (!txt || txt.length < 6) continue;
      const entry = `[${a.name}] ${c.author_name ? `${c.author_name}: ` : ''}${txt}`;
      rawNotes.push(entry);
      if (issueKeywords.test(txt)) {
        recurringIssues.push(entry);
      } else if (strengthKeywords.test(txt)) {
        strengths.push(entry);
      } else {
        chargedPoints.push(entry);
      }
    }

    // 2. Avaliação de rubrica
    const rubricMap = new Map<string, RubricCriterionData>();
    for (const crit of a.rubric || []) {
      if (crit.id) rubricMap.set(String(crit.id), crit);
    }
    if (a.rubric_assessment && typeof a.rubric_assessment === 'object') {
      for (const [critId, assess] of Object.entries(a.rubric_assessment)) {
        const crit = rubricMap.get(critId);
        const critLabel = crit?.description || `Critério ${critId}`;
        const maxPts = typeof crit?.points === 'number' ? crit.points : null;
        const pts = typeof assess?.points === 'number' ? assess.points : null;
        const comment = sanitizeHtmlToText(assess?.comments, 300);

        if (comment) {
          const line = `[${a.name} · ${critLabel}] ${comment}`;
          rawNotes.push(line);
          if (maxPts !== null && pts !== null && pts < maxPts) {
            recurringIssues.push(`${line} (${pts}/${maxPts} pts)`);
          } else if (maxPts !== null && pts !== null && pts >= maxPts) {
            strengths.push(`${line} (${pts}/${maxPts} pts)`);
          } else {
            chargedPoints.push(line);
          }
        } else if (maxPts !== null && pts !== null && pts < maxPts) {
          recurringIssues.push(`[${a.name}] Perda de nota em "${critLabel}" (${pts}/${maxPts} pts).`);
        } else if (maxPts !== null && pts !== null && pts >= maxPts && maxPts > 0) {
          strengths.push(`[${a.name}] Nota máxima em "${critLabel}" (${pts}/${maxPts} pts).`);
        }
      }
    }
  }

  const dedupe = (arr: string[], limit: number) => Array.from(new Set(arr)).slice(0, limit);

  return {
    course_id: courseId,
    course_name: courseName,
    charged_points: dedupe(chargedPoints, 12),
    recurring_issues: dedupe(recurringIssues, 15),
    strengths: dedupe(strengths, 10),
    raw_notes: dedupe(rawNotes, 25),
    updated_at: now,
  };
}

