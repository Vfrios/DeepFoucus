import type { Db } from 'mongodb';
import { computeStatementHash } from './pucAgentCore';

export const MODULE_EXERCISE_ID_OFFSET = 900_000_000_000;

export interface ModuleExerciseItem {
  id: number; // MODULE_EXERCISE_ID_OFFSET + fileId (não colide com canvas_id real)
  fileId: number;
  courseId: number;
  moduleId: number;
  moduleName: string;
  title: string;
  graded: boolean;
  dueLabel: string | null;
  dueAt: string | null;
  htmlUrl: string | null;
  position: number;
  deliverableStatus: string | null;
  githubUrl: string | null;
}

const EXERCISE_MODULE_NAME_RE =
  /\b(exerc[ií]cios?|listas?|atividades?\s+(?:em\s+papel|semanais?|presenciais?|pr[aá]ticas?)|estudos?\s+dirigidos?)\b/i;

const GRADED_MODULE_HINT_RE =
  /\b(em\s+papel|semanais?|semanal|para\s+entrega|entreg[aá]ve(?:l|is)|avaliativ[oa]s?|pontuad[oa]s?|valendo\s+nota)\b/i;

const UNGRADED_HINT_RE =
  /\b(n[aã]o\s+pontuad[oa]s?|sem\s+nota|fixa[cç][aã]o|revis[aã]o|opciona(?:l|is)|treino|extra)\b/i;

const LAB_HINT_RE = /\b(laborat[oó]rio|lab\b)\b/i;

const EXERCISE_ITEM_TITLE_RE =
  /\b(exerc[ií]cio|lista\s+(?:de\s+)?exerc|atividade\s+semanal|estudo\s+dirigido)\b/i;

const EXCLUDE_SUPPORT_FILE_RE =
  /\b(guia\s+de\s+solu[cç][aã]o|gabarito|resolu[cç][aã]o|solu[cç][aã]o|acompanhamento|planilha|cronograma|plano\s+de\s+ensino|slides?|ementa)\b/i;

function normalizeSimple(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function parseExerciseDueDateFromTitle(
  title: string,
  refYear = new Date().getFullYear()
): { dueLabel: string | null; dueAt: Date | null } {
  const m = String(title || '').match(/(?:para\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i);
  if (!m) return { dueLabel: null, dueAt: null };
  const day = Number(m[1]);
  const month = Number(m[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) {
    return { dueLabel: null, dueAt: null };
  }
  let year = refYear;
  if (m[3]) {
    const rawY = Number(m[3]);
    year = rawY < 100 ? 2000 + rawY : rawY;
  }
  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');
  const dueAt = new Date(`${year}-${mm}-${dd}T23:59:00-03:00`);
  if (Number.isNaN(dueAt.getTime())) {
    return { dueLabel: `${dd}/${mm}`, dueAt: null };
  }
  return { dueLabel: `${dd}/${mm}`, dueAt };
}

export interface DetectedModuleExercise {
  syntheticAssignmentId: number;
  fileId: number;
  courseId: number;
  moduleId: number;
  moduleName: string;
  title: string;
  graded: boolean;
  dueLabel: string | null;
  dueAt: Date | null;
  htmlUrl: string | null;
  position: number;
}

/**
 * Detecta exercícios em papel / presenciais publicados como arquivos em módulos do Canvas
 * (ex.: módulo "Exercícios semanais em papel" → "01 - Exercício semanal 1 (para 12/08)").
 * Ignora arquivos de apoio como "Guia de solução", "Gabarito" e "Acompanhamento de entregas".
 */
export function extractModuleExercisesFromModules(
  courseId: number,
  modules: Array<{
    canvas_id?: number;
    id?: number;
    name?: string;
    items?: Array<{
      id?: number;
      title?: string;
      type?: string;
      position?: number;
      content_id?: number | null;
      html_url?: string | null;
    }>;
  }>,
  refYear = new Date().getFullYear()
): DetectedModuleExercise[] {
  const results: DetectedModuleExercise[] = [];
  const seenFileIds = new Set<number>();

  for (const mod of modules) {
    const modName = String(mod.name || '').trim();
    const normModName = normalizeSimple(modName);
    const modId = Number(mod.canvas_id ?? mod.id ?? 0);
    const isExerciseModule = EXERCISE_MODULE_NAME_RE.test(normModName);
    const items = Array.isArray(mod.items) ? mod.items : [];
    const moduleHasDeliveryTracking = items.some((it) =>
      /\bacompanhamento\s+de\s+entregas?\b/i.test(normalizeSimple(String(it.title || '')))
    );
    const moduleLooksGraded =
      !UNGRADED_HINT_RE.test(normModName) &&
      (GRADED_MODULE_HINT_RE.test(normModName) || moduleHasDeliveryTracking);

    for (const item of items) {
      if (String(item.type || '').toLowerCase() !== 'file') continue;
      const fileId = Number(item.content_id || 0);
      if (!Number.isSafeInteger(fileId) || fileId <= 0) continue;
      if (seenFileIds.has(fileId)) continue;

      const title = String(item.title || '').trim();
      if (!title) continue;
      const normTitle = normalizeSimple(title);

      if (EXCLUDE_SUPPORT_FILE_RE.test(normTitle)) continue;
      if (!isExerciseModule && !EXERCISE_ITEM_TITLE_RE.test(normTitle)) continue;

      const { dueLabel, dueAt } = parseExerciseDueDateFromTitle(title, refYear);
      const explicitlyUngraded = UNGRADED_HINT_RE.test(normTitle) || UNGRADED_HINT_RE.test(normModName);
      const isLabWithoutDate = LAB_HINT_RE.test(`${normModName} ${normTitle}`) && !dueLabel;
      const graded =
        !explicitlyUngraded &&
        !isLabWithoutDate &&
        (moduleLooksGraded || Boolean(dueLabel) || GRADED_MODULE_HINT_RE.test(normTitle));

      seenFileIds.add(fileId);
      results.push({
        syntheticAssignmentId: MODULE_EXERCISE_ID_OFFSET + fileId,
        fileId,
        courseId,
        moduleId: modId,
        moduleName: modName || 'Exercícios',
        title,
        graded,
        dueLabel,
        dueAt,
        htmlUrl: item.html_url ? String(item.html_url) : null,
        position: Number(item.position ?? results.length + 1),
      });
    }
  }

  return results;
}

/**
 * Garante que cada exercício de módulo detectado tenha um registro sintético em `canvas_assignments`
 * (com `source: 'module_exercise'` e `points_possible: null` para não afetar Notas),
 * permitindo que o Assistente de Trabalhos, o Agente de Automação e o GitHub funcionem nativamente.
 */
export async function syncModuleExercisesToAssignments(
  db: Db,
  courseId: number,
  courseName: string,
  detected: DetectedModuleExercise[],
  now = new Date()
): Promise<void> {
  if (detected.length === 0) return;
  const col = db.collection('canvas_assignments');

  const existingIds = new Set(
    (
      await col
        .find(
          { course_id: courseId, source: 'module_exercise' },
          { projection: { canvas_id: 1 } }
        )
        .toArray()
    ).map((d) => Number(d.canvas_id))
  );

  const ops = detected.map((ex) => {
    const safeTitle = ex.title
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const safeMod = ex.moduleName
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const fileUrl = `https://pucminas.instructure.com/courses/${courseId}/files/${ex.fileId}`;
    const description = `<p>Exercício em papel do módulo <strong>${safeMod}</strong>. O enunciado está <a href="${fileUrl}" title="${safeTitle}" target="_blank" rel="noopener noreferrer">aqui.</a></p>`;
    const statementHash = computeStatementHash(description);

    return {
      updateOne: {
        filter: { course_id: courseId, canvas_id: ex.syntheticAssignmentId },
        update: {
          $set: {
            course_id: courseId,
            course_name: courseName,
            canvas_id: ex.syntheticAssignmentId,
            source: 'module_exercise',
            source_file_id: ex.fileId,
            module_name: ex.moduleName,
            module_exercise_graded: ex.graded,
            name: ex.title,
            description,
            statement_hash: statementHash,
            due_at: ex.dueAt,
            points_possible: null,
            submission_types: ['on_paper'],
            html_url: ex.htmlUrl || fileUrl,
            attachments: [
              {
                id: ex.fileId,
                display_name: ex.title,
                size: 0,
                content_type: 'application/pdf',
              },
            ],
            updated_at: now,
          },
          $setOnInsert: {
            created_at: now,
            first_seen_at: now,
            workflow_state: 'unsubmitted',
            submitted_at: null,
            score: null,
            grade: null,
            late: false,
            missing: false,
            excused: false,
            assignment_kind: 'one_shot',
          },
        },
        upsert: true,
      },
    };
  });

  if (ops.length > 0) {
    await col.bulkWrite(ops, { ordered: false });
  }

  // Remove exercícios de módulo antigos que deixaram de existir no Canvas (se não tiverem entrega salva)
  const activeIds = new Set(detected.map((d) => d.syntheticAssignmentId));
  const staleIds = [...existingIds].filter((id) => !activeIds.has(id));
  if (staleIds.length > 0) {
    await col.deleteMany({ course_id: courseId, source: 'module_exercise', canvas_id: { $in: staleIds } });
  }
}
