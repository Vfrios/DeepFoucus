import type { PublicRepoContextResult } from '../pucPublicRepo';

export type AssignmentKind = 'multi_part' | 'one_shot';

export type DeliverableStatus =
  | 'rascunho'
  | 'enviado_a_verificar'
  | 'revisada_por_mim'
  | 'validada'
  | 'entrega_gerada';

export type AssignmentDeliveryFormat = 'manuscrito' | 'digitado' | 'codigo' | 'link' | 'arquivo';

export type PartTimelineState =
  | 'bloqueada'
  | 'liberada'
  | 'entrega_gerada'
  | 'em_revisao'
  | 'enviada_por_mim'
  | 'aguardando_correcao'
  | 'corrigida';

export const DELIVERABLE_STATUS_LABEL: Record<DeliverableStatus, string> = {
  rascunho: 'Rascunho',
  enviado_a_verificar: 'Enviado a verificar',
  revisada_por_mim: 'Revisada por mim',
  validada: 'Verificado',
  entrega_gerada: 'No GitHub (verificado)',
};

/**
 * Normaliza status legados ('pronta' -> 'validada') para o ciclo atual:
 * rascunho / enviado_a_verificar -> revisada_por_mim -> validada (verificado) -> entrega_gerada (no GitHub)
 */
export function normalizeDeliverableStatus(raw: unknown): DeliverableStatus {
  if (
    raw === 'rascunho' ||
    raw === 'enviado_a_verificar' ||
    raw === 'revisada_por_mim' ||
    raw === 'validada' ||
    raw === 'entrega_gerada'
  ) {
    return raw;
  }
  if (raw === 'pronta' || raw === 'verificado') return 'validada';
  return 'rascunho';
}

export const PART_TIMELINE_LABEL: Record<PartTimelineState, string> = {
  bloqueada: 'Bloqueada',
  liberada: 'Liberada',
  entrega_gerada: 'Entrega gerada',
  em_revisao: 'Em revisão',
  enviada_por_mim: 'Enviada por mim',
  aguardando_correcao: 'Aguardando correção',
  corrigida: 'Corrigida',
};

export interface SubmissionCommentData {
  author_name?: string | null;
  comment?: string | null;
  created_at?: Date | string | null;
}

export interface RubricCriterionData {
  id?: string | null;
  description: string;
  long_description?: string;
  points: number;
}

export interface RubricAssessmentEntryData {
  points?: number | null;
  comments?: string | null;
}

export interface AssignmentRecord {
  canvas_id: number;
  course_id: number;
  course_name?: string;
  name: string;
  description?: string | null;
  due_at?: Date | string | null;
  lock_at?: Date | string | null;
  locked_for_user?: boolean | null;
  points_possible?: number | null;
  html_url?: string | null;
  submission_types?: string[];
  group_category_id?: number | null;
  workflow_state?: string | null;
  submitted_at?: Date | string | null;
  submission_body?: string | null;
  score?: number | null;
  grade?: string | null;
  late?: boolean;
  missing?: boolean;
  excused?: boolean;
  attachments?: Array<{ id?: number | null; display_name: string; size?: number; content_type?: string }>;
  rubric?: RubricCriterionData[];
  submission_comments?: SubmissionCommentData[];
  rubric_assessment?: Record<string, RubricAssessmentEntryData> | null;
  assignment_kind?: AssignmentKind;
  assignment_kind_manual?: boolean;
  project_id?: string | null;
}

export interface ProjectPartSpec {
  assignment_id: number;
  name: string;
  order: number;
  depends_on: number | null;
  due_at: Date | null;
  suggested_start_at: Date | null;
  suggested_review_at: Date | null;
}

export interface MultiPartProjectSpec {
  project_id: string;
  course_id: number;
  course_name: string;
  title: string;
  manual?: boolean;
  parts: ProjectPartSpec[];
}

export interface AssignmentClassificationResult {
  classifications: Map<
    number,
    {
      assignment_kind: AssignmentKind;
      project_id: string | null;
      part_order: number | null;
      depends_on: number | null;
    }
  >;
  projects: MultiPartProjectSpec[];
}

export interface CourseLessonSummary {
  course_id: number;
  course_name: string;
  charged_points: string[];
  recurring_issues: string[];
  strengths: string[];
  raw_notes: string[];
  updated_at: Date;
}

export interface ContextPageInput {
  title: string;
  body?: string | null;
  html_url?: string | null;
}

export interface ContextFileInput {
  display_name: string;
  origin_path?: string;
  extracted_text?: string;
}

export interface ExtractedAttachmentText {
  fileId?: number;
  name: string;
  contentType: string;
  text: string;
  pages?: number;
  charsExtracted?: number;
  status?: 'ok' | 'empty' | 'error' | 'too_large';
  error?: string;
  truncated?: boolean;
  needsVision?: boolean;
  visionReason?: string | null;
}

export interface DetectedQuestionsSummary {
  total: number;
  closed: number;
  open: number;
  other: number;
  questionNumbers: number[];
  hasCrosswordOrGrid: boolean;
  hasFiguresOrTables: boolean;
}

export interface CompletenessCheckResult {
  expectedCount: number;
  answeredCount: number;
  expectedNumbers: number[];
  answeredNumbers: number[];
  missingNumbers: number[];
  passed: boolean;
}

export interface TitleDivergenceResult {
  hasDivergence: boolean;
  reason: string | null;
  detectedAttachmentTitle: string | null;
}

export interface GenerationSourceRef {
  kind:
    | 'enunciado'
    | 'anexo'
    | 'visao_pdf'
    | 'repositorio_publico'
    | 'pagina_curso'
    | 'arquivo_curso'
    | 'entrega_anterior'
    | 'meu_projeto'
    | 'licoes_professor'
    | 'enunciado_manual';
  label: string;
  detail?: string;
}

export interface UnderstandingAttachmentItem {
  fileId?: number;
  name: string;
  contentType: string;
  pages: number;
  charsExtracted: number;
  status: 'ok' | 'empty' | 'error' | 'too_large';
  needsVision: boolean;
  visionReason?: string | null;
  error?: string;
}

export interface UnderstandingSummary {
  assignmentId: number;
  assignmentName: string;
  courseId: number;
  courseName: string;
  submissionTypes: string[];
  detectedFormat: AssignmentDeliveryFormat;
  isHandwritten: boolean;
  handwrittenKeywords: string[];
  isGroup: boolean;
  dueAt: string | null;
  pointsPossible: number | null;
  hasRubric: boolean;
  attachments: UnderstandingAttachmentItem[];
  questions: DetectedQuestionsSummary;
  titleDivergence: TitleDivergenceResult;
  unreadableAttachments: boolean;
  needsVision: boolean;
  canProceed: boolean;
  blockReason: string | null;
  sourcesPreview: GenerationSourceRef[];
}

export interface PreviousSubmissionInput {
  assignment_id: number;
  name: string;
  submitted_at?: Date | string | null;
  score?: number | null;
  points_possible?: number | null;
  grade?: string | null;
  submitted_text?: string | null;
  attachments_text?: ExtractedAttachmentText[];
  comments?: SubmissionCommentData[];
  rubric_assessment?: Record<string, RubricAssessmentEntryData> | null;
  rubric?: RubricCriterionData[];
}

export interface PreviousPartApprovedInput {
  assignment_id: number;
  name: string;
  approved_markdown?: string | null;
  score?: number | null;
  points_possible?: number | null;
  grade?: string | null;
  comments?: SubmissionCommentData[];
  rubric_assessment?: Record<string, RubricAssessmentEntryData> | null;
}

export interface BuildContextInput {
  courseName: string;
  assignment: AssignmentRecord;
  assignmentAttachments?: ExtractedAttachmentText[];
  publicRepos?: PublicRepoContextResult[];
  manualStatement?: string | null;
  myProject?: string | null;
  coursePages?: ContextPageInput[];
  courseFiles?: ContextFileInput[];
  previousSubmissions?: PreviousSubmissionInput[];
  previousPartApproved?: PreviousPartApprovedInput | null;
  teacherLessons?: CourseLessonSummary | null;
  groupMembers?: string[];
  studentName?: string | null;
  isHandwritten?: boolean;
  isGroup?: boolean;
  detectedQuestions?: DetectedQuestionsSummary | null;
  visionPagesUsed?: number;
  maxContextChars?: number;
}

export interface BuiltDeliverableContext {
  assignmentId: number;
  assignmentName: string;
  promptDataBlock: string;
  totalChars: number;
  preferLongContextModel: boolean;
  includedMaterialsCount: number;
  includedPreviousCount: number;
  expectsCode: boolean;
  hasRubric: boolean;
  isHandwritten: boolean;
  isGroup: boolean;
  detectedQuestions: DetectedQuestionsSummary;
  usedSources: GenerationSourceRef[];
}

export interface ExportGateResult {
  allowed: boolean;
  reasons: string[];
  pendingPlaceholders: string[];
}

export interface ExtractedCodeFile {
  path: string;
  language: string;
  content: string;
}

export const DEFAULT_MAX_CONTEXT_CHARS = 48_000;
export const LONG_CONTEXT_THRESHOLD_CHARS = 22_000;

export const CONTEXT_STOP_WORDS = new Set([
  'para', 'como', 'mais', 'pelo', 'pela', 'pelos', 'pelas', 'sobre', 'entre',
  'com', 'sem', 'uma', 'uns', 'umas', 'dos', 'das', 'que', 'nao', 'não',
  'trabalho', 'atividade', 'entrega', 'parte', 'etapa', 'fase', 'curso', 'aluno',
]);

