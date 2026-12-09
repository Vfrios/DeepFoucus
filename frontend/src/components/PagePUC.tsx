import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDevice } from '../device/useDevice';
import { api } from '../lib/api';
import {
  DeliveryStatus,
  formatDurationMs,
  formatGradeValue,
  formatSaoPauloDateTime,
  isDueTodaySaoPaulo,
  isDueWithinDaysSaoPaulo,
  renderMarkdownToHtml,
  sanitizeCanvasHtml,
  statusBadgeInfo,
} from '../lib/canvasHtml';
import PucWorkAssistantModal, { AssistantGenerationJob, DeliverableStatus } from './PucWorkAssistantModal';
import PucGithubConfigPanel, { GithubConfigStatus } from './PucGithubConfigPanel';
import PucAgentPanel from './PucAgentPanel';

interface TokenStatus {
  configured: boolean;
  decryptError?: boolean;
  savedAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  expiringSoon: boolean;
  expired: boolean;
  expired401: boolean;
  canvasUserName: string | null;
}

interface SyncProgress {
  running: boolean;
  mode: 'light' | 'full' | null;
  stage: string | null;
  currentCourse: string | null;
  completedCourses: number;
  totalCourses: number;
  startedAt: string | null;
}

interface GlobalSummary {
  pending: number;
  overdue: number;
  submitted: number;
  graded: number;
  dueToday: number;
  dueThisWeek: number;
  unreadAnnouncements: number;
  awaitingReview?: number;
  readyToSubmit?: number;
}

interface LastSyncInfo {
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  mode: 'light' | 'full';
  status: 'ok' | 'partial' | 'error';
  coursesDiscovered: number | null;
  coursesSynced: number | null;
  coursesHidden: number | null;
  error: string | null;
  warningsCount: number;
}

interface PucStatusResponse {
  token: TokenStatus;
  syncing: boolean;
  progress: SyncProgress;
  summary: GlobalSummary;
  lastSync: LastSyncInfo | null;
}

interface PucCourse {
  id: number;
  name: string;
  courseCode: string;
  termId: number | null;
  termName: string;
  termStartAt: string | null;
  sortOrder?: number | null;
  hidden: boolean;
  aiAllowed?: boolean;
  groupMembers?: string[];
  aliases: string[];
  autoAliases: string[];
  filesCount: number;
  assignmentsCount: number;
  announcementsCount: number;
  earnedPoints?: number;
  pagesCount: number;
  lastSyncedAt: string | null;
}

interface AssignmentAttachment {
  id: number | null;
  display_name: string;
  size: number;
  content_type: string;
}

interface RubricCriterion {
  id: string | null;
  description: string;
  long_description: string;
  points: number;
}

interface PucAssignment {
  id: number;
  courseId: number;
  courseName?: string;
  name: string;
  description?: string | null;
  dueAt: string | null;
  lockAt?: string | null;
  lockedForUser?: boolean;
  pointsPossible: number | null;
  htmlUrl: string | null;
  submissionTypes: string[];
  allowedExtensions?: string[];
  workflowState: string;
  submittedAt: string | null;
  score: number | null;
  grade: string | null;
  late: boolean;
  missing: boolean;
  excused: boolean;
  deliveryStatus: DeliveryStatus;
  attachments?: AssignmentAttachment[];
  rubric?: RubricCriterion[];
  assignmentKind?: 'multi_part' | 'one_shot';
  projectId?: string | null;
  partOrder?: number | null;
  dependsOn?: number | null;
  deliverableStatus?: DeliverableStatus | null;
  readyToSubmit?: boolean;
  isHandwritten?: boolean;
  githubUrl?: string | null;
  hasPendingGithub?: boolean;
  statementChanged?: boolean;
  pendingPlaceholdersCount?: number;
}

interface ReadyToSubmitItem {
  courseId: number;
  courseName: string;
  assignmentId: number;
  assignmentName: string;
  githubUrl: string | null;
  version: number | null;
  dueAt: string | null;
  htmlUrl: string | null;
}

function getDeliverableBadge(status: DeliverableStatus): { label: string; tone: string } {
  if (status === 'entrega_gerada') return { label: 'No GitHub (verificado)', tone: 'ok' };
  if (status === 'validada') return { label: 'Verificado', tone: 'accent' };
  if (status === 'enviado_a_verificar') return { label: 'Enviado a verificar', tone: 'accent' };
  if (status === 'revisada_por_mim') return { label: 'Revisada por mim', tone: 'warm' };
  return { label: 'Rascunho', tone: 'muted' };
}

interface MultiPartProjectSummary {
  projectId: string;
  courseId: number;
  courseName: string;
  title: string;
  manual: boolean;
  aiAllowed: boolean;
  parts: Array<{
    assignmentId: number;
    name: string;
    order: number;
    dependsOn: number | null;
    dueAt: string | null;
    timelineState: string;
    timelineLabel: string;
    deliverableStatus: DeliverableStatus | null;
    score: number | null;
    pointsPossible: number | null;
  }>;
}

interface AwaitingReviewItem {
  courseId: number;
  courseName: string;
  assignmentId: number;
  assignmentName: string;
  status: DeliverableStatus;
  statusLabel: string;
  pendingPlaceholdersCount: number;
  updatedAt: string | null;
}

interface PucAnnouncement {
  id: number;
  courseId: number;
  courseName?: string;
  title: string;
  message: string;
  postedAt: string | null;
  htmlUrl: string | null;
  authorName: string | null;
  read: boolean;
}

interface PucPageSummary {
  slug: string;
  courseId: number;
  title: string;
  htmlUrl: string | null;
  updatedAt: string | null;
}

interface PucPageDetail extends PucPageSummary {
  body: string;
}

interface PucModuleExercise {
  id: number;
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
  deliverableStatus: DeliverableStatus | null;
  githubUrl: string | null;
}

interface PucFile {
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

interface UpcomingResponse {
  assignments: PucAssignment[];
  announcements: PucAnnouncement[];
}

interface AskItemRef {
  kind: 'assignment' | 'announcement' | 'page' | 'file';
  title: string;
  courseName: string;
  status?: string;
  dueAt?: string | null;
  htmlUrl: string | null;
}

interface ChatEntry {
  id: string;
  question: string;
  answer?: string;
  items?: AskItemRef[];
  error?: string;
  loading?: boolean;
}

type CourseTab = 'assignments' | 'announcements' | 'grades' | 'pages' | 'files';
type AssignmentFilter = 'pending' | 'overdue' | 'submitted' | 'all';
type QuickFilter = null | 'today' | 'week' | 'overdue' | 'pending';

const PUC_PASSING_GRADE = 60;

const NON_ONLINE_SUBMISSION_TYPES = new Set(['none', 'on_paper', 'not_graded']);
const EXPLICIT_WORK_TITLE_RE =
  /^(?:exercicio|exercicios|atividade|atividades|lista|trabalho|tp\b|tarefa|pratica|laboratorio|lab\b|estudo\s+dirigido)/i;
const NON_WORK_TITLE_RE =
  /\b(provas?|ada|reavaliac(?:ao|oes)|substitutiva|segunda\s+chamada|2[aª]\s+chamada|exame\s+(?:final|especial|suplementar)|avaliacao\s+especial)\b/i;

function normalizeForMatch(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isDeliverableWorkAssignment(a: PucAssignment): boolean {
  if (a.deliveryStatus === 'sem_entrega_online') return false;

  const types = Array.isArray(a.submissionTypes)
    ? a.submissionTypes.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const hasOnlyNonOnline =
    types.length > 0 && types.every((t) => NON_ONLINE_SUBMISSION_TYPES.has(t));
  if (hasOnlyNonOnline) return false;

  const normalizedName = normalizeForMatch(a.name).trim();
  if (!EXPLICIT_WORK_TITLE_RE.test(normalizedName) && NON_WORK_TITLE_RE.test(normalizedName)) {
    return false;
  }

  return true;
}

const COMPACT_PART_TAG_RE = /\(\s*p(\d{1,2})\s*\)|\b(tp\d*|trabalho\s+pratico|projeto)\s*[-–—:]+\s*\(?p(\d{1,2})\)?/i;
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

function extractProjectPartSignature(
  name: string
): { prefix: string; keyword: string | null; partNum: number } | null {
  const norm = normalizeForMatch(name).trim();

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

type FileCategoryKey =
  | 'trabalhos'
  | 'entregas'
  | 'aulas'
  | 'exercicios'
  | 'provas'
  | 'codigo'
  | 'outros';

const FILE_CATEGORIES: Array<{ key: FileCategoryKey; label: string }> = [
  { key: 'trabalhos', label: 'Trabalhos e Sprints' },
  { key: 'entregas', label: 'Minhas Entregas' },
  { key: 'aulas', label: 'Aulas e Slides' },
  { key: 'exercicios', label: 'Listas e Exercícios' },
  { key: 'provas', label: 'Provas e Avaliações' },
  { key: 'codigo', label: 'Código e Dados' },
  { key: 'outros', label: 'Outros Materiais' },
];

const FILE_CATEGORY_LABEL: Record<FileCategoryKey, string> = Object.fromEntries(
  FILE_CATEGORIES.map((c) => [c.key, c.label])
) as Record<FileCategoryKey, string>;

const CODE_DATA_EXTS = new Set([
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz',
  'java', 'py', 'js', 'ts', 'tsx', 'jsx', 'c', 'cpp', 'h', 'hpp', 'cs',
  'go', 'rs', 'rb', 'php', 'sql', 'json', 'csv', 'xml', 'yaml', 'yml',
  'html', 'css', 'scss', 'ipynb', 'sh', 'bat', 'jar', 'class', 'md',
]);

function getFileExtension(file: PucFile): string {
  const candidate = (file.filename || file.displayName || '').trim();
  const match = candidate.match(/\.([a-z0-9]{1,8})$/i);
  return match ? match[1].toLowerCase() : '';
}

function categorizePucFile(file: PucFile): FileCategoryKey {
  if (file.source === 'submission') return 'entregas';
  if (file.source === 'assignment') return 'trabalhos';

  const haystack = normalizeForMatch(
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

function formatGradePoints(value: number): string {
  return formatGradeValue(value);
}

type GradeVisualTone = 'sim' | 'below' | 'exact' | 'above' | 'neutral';

function getGradeTone(
  score: number | null,
  possible: number | null,
  isSimulated = false
): GradeVisualTone {
  if (isSimulated) return 'sim';
  if (typeof score !== 'number' || typeof possible !== 'number' || possible <= 0) {
    return 'neutral';
  }
  const pct = (score / possible) * 100;
  if (Math.abs(pct - 60) < 0.05) return 'exact';
  return pct > 60 ? 'above' : 'below';
}

const SUGGESTED_QUESTIONS = [
  'O que falta entregar?',
  'O que vence esta semana?',
  'Quais avisos novos tenho?',
  'Quando é a próxima prova?',
];

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildOfflineSrcDoc(title: string, body: string): string {
  const safeTitle = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8" /><title>${safeTitle}</title>
<style>
  body { font-family: 'Segoe UI', Roboto, system-ui, sans-serif; color: #ece6da; background: #141b23; margin: 0; padding: 16px; line-height: 1.6; font-size: 14px; }
  a { color: #86d7c0; }
  img { max-width: 100%; height: auto; border-radius: 6px; }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; }
  th, td { border: 1px solid #2b3644; padding: 6px 8px; text-align: left; }
  pre, code { background: #1e2733; padding: 2px 5px; border-radius: 4px; }
</style></head><body>${body || '<p><em>Página sem conteúdo.</em></p>'}</body></html>`;
}

function extractApiError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  try {
    const parsed = JSON.parse(err.message) as { error?: string };
    if (parsed?.error) return parsed.error;
  } catch {
    // texto simples
  }
  return err.message || fallback;
}

export default function PagePUC() {
  const { view } = useDevice();
  const isMobile = view === 'mobile';

  const [status, setStatus] = useState<PucStatusResponse | null>(null);
  const [courses, setCourses] = useState<PucCourse[]>([]);
  const [upcoming, setUpcoming] = useState<UpcomingResponse>({ assignments: [], announcements: [] });
  const [loadingInit, setLoadingInit] = useState(true);
  const [initError, setInitError] = useState('');

  // Token form
  const [tokenInput, setTokenInput] = useState('');
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [savingToken, setSavingToken] = useState(false);
  const [tokenMessage, setTokenMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Sync
  const [syncing, setSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState('');

  // Quick filter at top (Extra #2)
  const [quickFilter, setQuickFilter] = useState<QuickFilter>(null);

  // AI Chat (Req #4)
  const [aiOpen, setAiOpen] = useState(false);
  const [aiInput, setAiInput] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [chatHistory, setChatHistory] = useState<ChatEntry[]>([]);

  // Course list, selection & aliases editor
  const [showHidden, setShowHidden] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<number | null>(null);
  const [mobileShowCourses, setMobileShowCourses] = useState(false);
  const [mobileTab, setMobileTab] = useState<'materias' | 'avisos'>('materias');
  const [togglingCourseId, setTogglingCourseId] = useState<number | null>(null);
  const [editingAliasCourseId, setEditingAliasCourseId] = useState<number | null>(null);
  const [aliasInput, setAliasInput] = useState('');
  const [savingAlias, setSavingAlias] = useState(false);

  // Course detail tabs & assignment filter
  const [activeTab, setActiveTab] = useState<CourseTab>('assignments');
  const [assignmentFilter, setAssignmentFilter] = useState<AssignmentFilter>('all');
  const [tabLoading, setTabLoading] = useState(false);
  const [tabError, setTabError] = useState('');
  const [assignments, setAssignments] = useState<PucAssignment[]>([]);
  const [moduleExercises, setModuleExercises] = useState<PucModuleExercise[]>([]);
  const [announcements, setAnnouncements] = useState<PucAnnouncement[]>([]);
  const [pages, setPages] = useState<PucPageSummary[]>([]);
  const [files, setFiles] = useState<PucFile[]>([]);
  const [fileSearch, setFileSearch] = useState('');
  const [fileCategoryFilter, setFileCategoryFilter] = useState<'all' | FileCategoryKey>('all');
  const [fileGroupMode, setFileGroupMode] = useState<'category' | 'folder'>('category');
  const [simulatedScores, setSimulatedScores] = useState<Record<number, number>>({});
  const [editingGradeId, setEditingGradeId] = useState<number | null>(null);
  const [editingGradeDraft, setEditingGradeDraft] = useState('');

  // Modals / Bottom sheets
  const [openAssignment, setOpenAssignment] = useState<PucAssignment | null>(null);
  const [openAnnouncement, setOpenAnnouncement] = useState<PucAnnouncement | null>(null);
  const [openPage, setOpenPage] = useState<PucPageDetail | null>(null);
  const [loadingPageSlug, setLoadingPageSlug] = useState<string | null>(null);

  // Assistente de Trabalhos PUC
  const [assistantTarget, setAssistantTarget] = useState<{ courseId: number; assignmentId: number } | null>(null);
  const [courseProjects, setCourseProjects] = useState<MultiPartProjectSummary[]>([]);
  const [allProjects, setAllProjects] = useState<MultiPartProjectSummary[]>([]);
  const [awaitingReviewItems, setAwaitingReviewItems] = useState<AwaitingReviewItem[]>([]);
  const [readyToSubmitItems, setReadyToSubmitItems] = useState<ReadyToSubmitItem[]>([]);
  const [activeGenerations, setActiveGenerations] = useState<AssistantGenerationJob[]>([]);
  const [completedBgNotice, setCompletedBgNotice] = useState<{
    courseId: number;
    assignmentId: number;
    assignmentName: string;
  } | null>(null);
  const [showAwaitingReview, setShowAwaitingReview] = useState(false);
  const [showReadyToSubmit, setShowReadyToSubmit] = useState(false);
  const [togglingAiCourseId, setTogglingAiCourseId] = useState<number | null>(null);
  const [githubOpen, setGithubOpen] = useState(false);
  const [githubStatus, setGithubStatus] = useState<GithubConfigStatus | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentBadge, setAgentBadge] = useState<{ enabled: boolean; paused: boolean; activeJobs: number }>({
    enabled: false,
    paused: false,
    activeJobs: 0,
  });

  // Downloads & inline PDF preview
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const [resolvingExerciseIds, setResolvingExerciseIds] = useState<Record<number, boolean>>({});
  const [pdfPreview, setPdfPreview] = useState<{
    title: string;
    downloadPath: string;
    url: string | null;
    loading: boolean;
    error: string;
  } | null>(null);
  const [solutionPreview, setSolutionPreview] = useState<{
    courseId: number;
    assignmentId: number;
    title: string;
    markdown: string;
    loading: boolean;
    error: string;
    copied: boolean;
  } | null>(null);

  // Envio manual de anexos ao Canvas (somente dono)
  const [submitPanelOpen, setSubmitPanelOpen] = useState(false);
  const [submitFiles, setSubmitFiles] = useState<File[]>([]);
  const [submitComment, setSubmitComment] = useState('');
  const [submittingCanvas, setSubmittingCanvas] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');

  const loadBaseData = useCallback(async () => {
    setInitError('');
    try {
      const [st, cr, up, revSum, projs, ghCfg] = await Promise.all([
        api<PucStatusResponse>('/puc/status'),
        api<PucCourse[]>('/puc/courses'),
        api<UpcomingResponse>('/puc/upcoming'),
        api<{
          awaitingReviewCount: number;
          readyToSubmitCount?: number;
          readyToSubmitItems?: ReadyToSubmitItem[];
          activeGenerations?: AssistantGenerationJob[];
          items: AwaitingReviewItem[];
        }>('/puc/assistant/summary').catch(() => ({
          awaitingReviewCount: 0,
          readyToSubmitCount: 0,
          readyToSubmitItems: [],
          activeGenerations: [],
          items: [],
        })),
        api<MultiPartProjectSummary[]>('/puc/assistant/projects').catch(() => []),
        api<GithubConfigStatus>('/puc/assistant/github/config').catch(() => null),
      ]);
      setStatus(st);
      setSyncing(st.syncing);
      setCourses(cr);
      setUpcoming(up);
      setAwaitingReviewItems(revSum.items || []);
      setReadyToSubmitItems(revSum.readyToSubmitItems || []);
      setActiveGenerations(revSum.activeGenerations || []);
      setAllProjects(projs || []);
      setGithubStatus(ghCfg);
      const tokenExpiringVerySoon =
        st.token.daysRemaining !== null && st.token.daysRemaining <= 5;
      if (
        !st.token.configured ||
        st.token.expired ||
        st.token.expired401 ||
        st.token.decryptError ||
        tokenExpiringVerySoon
      ) {
        setShowTokenForm(true);
      }
      setSelectedCourseId((prev) => {
        if (prev && cr.some((c) => c.id === prev)) return prev;
        const firstVisible = cr.find((c) => !c.hidden);
        return firstVisible ? firstVisible.id : cr[0]?.id ?? null;
      });
    } catch (err) {
      setInitError(extractApiError(err, 'Não foi possível carregar os dados da PUC.'));
    } finally {
      setLoadingInit(false);
    }
  }, []);

  // Acompanha gerações do Modo Assistente em segundo plano mesmo após fechar o modal
  useEffect(() => {
    if (activeGenerations.length === 0) return;

    let cancelled = false;
    const prevJobs = activeGenerations;
    const timer = window.setInterval(() => {
      void api<{
        awaitingReviewCount: number;
        readyToSubmitCount?: number;
        readyToSubmitItems?: ReadyToSubmitItem[];
        activeGenerations?: AssistantGenerationJob[];
        items: AwaitingReviewItem[];
      }>('/puc/assistant/summary')
        .then((revSum) => {
          if (cancelled) return;
          const nextActive = revSum.activeGenerations || [];
          setAwaitingReviewItems(revSum.items || []);
          setReadyToSubmitItems(revSum.readyToSubmitItems || []);
          setActiveGenerations(nextActive);

          const finishedJob = prevJobs.find(
            (oldJob) => !nextActive.some((cur) => cur.jobId === oldJob.jobId)
          );
          if (finishedJob) {
            if (
              !assistantTarget ||
              assistantTarget.courseId !== finishedJob.courseId ||
              assistantTarget.assignmentId !== finishedJob.assignmentId
            ) {
              setCompletedBgNotice({
                courseId: finishedJob.courseId,
                assignmentId: finishedJob.assignmentId,
                assignmentName: finishedJob.assignmentName,
              });
            }
            if (selectedCourseId) {
              api<PucAssignment[]>(`/puc/${selectedCourseId}/assignments`)
                .then(setAssignments)
                .catch(() => undefined);
              api<MultiPartProjectSummary[]>(`/puc/assistant/projects?courseId=${selectedCourseId}`)
                .then(setCourseProjects)
                .catch(() => undefined);
            }
          }
        })
        .catch(() => undefined);
    }, 3000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeGenerations, assistantTarget, selectedCourseId]);

  useEffect(() => {
    void loadBaseData();
    // Deep-link via Web Push (/?page=puc&courseId=...&assignmentId=... ou ?tab=agent)
    try {
      const params = new URLSearchParams(window.location.search);
      const cid = Number(params.get('courseId') || '');
      const aid = Number(params.get('assignmentId') || '');
      if (Number.isSafeInteger(cid) && cid > 0 && Number.isSafeInteger(aid) && aid > 0) {
        setSelectedCourseId(cid);
        setAssistantTarget({ courseId: cid, assignmentId: aid });
      } else if (params.get('tab') === 'agent') {
        setAgentOpen(true);
      }
    } catch {
      // ignore
    }
  }, [loadBaseData]);

  // Polling leve do progresso enquanto o sync está em andamento
  useEffect(() => {
    if (!syncing) return;
    const timer = window.setInterval(() => {
      api<PucStatusResponse>('/puc/status')
        .then((st) => {
          setStatus(st);
          if (!st.syncing) {
            setSyncing(false);
            void loadBaseData();
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [syncing, loadBaseData]);

  // Carrega dados da aba ativa do curso selecionado
  useEffect(() => {
    if (!selectedCourseId) return;
    if (isMobile && !mobileShowCourses) return;

    let cancelled = false;
    setTabLoading(true);
    setTabError('');

    const loadTab = async () => {
      try {
        if (activeTab === 'assignments' || activeTab === 'grades') {
          const [data, projs, modEx] = await Promise.all([
            api<PucAssignment[]>(`/puc/${selectedCourseId}/assignments`),
            api<MultiPartProjectSummary[]>(`/puc/assistant/projects?courseId=${selectedCourseId}`).catch(() => []),
            api<PucModuleExercise[]>(`/puc/${selectedCourseId}/module-exercises`).catch(() => []),
          ]);
          if (!cancelled) {
            setAssignments(data);
            setCourseProjects(projs);
            setModuleExercises(modEx);
          }
        } else if (activeTab === 'announcements') {
          const data = await api<PucAnnouncement[]>(`/puc/${selectedCourseId}/announcements`);
          if (!cancelled) setAnnouncements(data);
        } else if (activeTab === 'pages') {
          const data = await api<PucPageSummary[]>(`/puc/${selectedCourseId}/pages`);
          if (!cancelled) setPages(data);
        } else if (activeTab === 'files') {
          const data = await api<PucFile[]>(`/puc/${selectedCourseId}/files`);
          if (!cancelled) setFiles(data);
        }
      } catch (err) {
        if (!cancelled) setTabError(extractApiError(err, 'Erro ao carregar dados do curso.'));
      } finally {
        if (!cancelled) setTabLoading(false);
      }
    };

    void loadTab();
    return () => {
      cancelled = true;
    };
  }, [selectedCourseId, activeTab, isMobile, mobileShowCourses]);

  const handleSaveToken = async (event: FormEvent) => {
    event.preventDefault();
    if (savingToken || !tokenInput.trim()) return;
    setSavingToken(true);
    setTokenMessage(null);
    try {
      const res = await api<{ ok: boolean; token: TokenStatus }>('/puc/token', {
        method: 'POST',
        body: JSON.stringify({ token: tokenInput.trim() }),
      });
      setTokenInput('');
      setShowTokenForm(false);
      setTokenMessage({
        kind: 'ok',
        text: res.token.canvasUserName
          ? `Token validado para ${res.token.canvasUserName}.`
          : 'Token salvo e validado com sucesso.',
      });
      await loadBaseData();
    } catch (err) {
      setTokenMessage({
        kind: 'err',
        text: extractApiError(err, 'Não foi possível validar o token.'),
      });
    } finally {
      setSavingToken(false);
    }
  };

  const handleSync = async (mode: 'light' | 'full') => {
    if (syncing) return;
    setSyncing(true);
    setSyncFeedback('');
    try {
      const res = await api<{
        ok: boolean;
        coursesSynced?: number;
        durationMs?: number;
        warnings?: string[];
        error?: string;
      }>('/puc/sync', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      if (res.ok) {
        const label = mode === 'full' ? 'Sincronização completa' : 'Sync leve';
        const dur = formatDurationMs(res.durationMs);
        const warnCount = res.warnings?.length || 0;
        setSyncFeedback(
          warnCount > 0
            ? `${label} concluído em ${dur} (${res.coursesSynced ?? 0} cursos, ${warnCount} aviso(s)).`
            : `${label} concluído em ${dur} (${res.coursesSynced ?? 0} cursos).`
        );
      } else {
        setSyncFeedback(res.error || 'Sincronização finalizada com erro.');
      }
      await loadBaseData();
    } catch (err) {
      setSyncFeedback(extractApiError(err, 'Falha ao sincronizar com o Canvas.'));
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleAiAllowed = async (course: PucCourse) => {
    if (togglingAiCourseId === course.id) return;
    setTogglingAiCourseId(course.id);
    try {
      const nextVal = course.aiAllowed === false;
      const updated = await api<{ id: number; aiAllowed: boolean }>(`/puc/courses/${course.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ aiAllowed: nextVal }),
      });
      setCourses((prev) =>
        prev.map((c) => (c.id === updated.id ? { ...c, aiAllowed: updated.aiAllowed } : c))
      );
    } catch (err) {
      setInitError(extractApiError(err, 'Não foi possível atualizar a permissão de IA do curso.'));
    } finally {
      setTogglingAiCourseId(null);
    }
  };

  const handleToggleHidden = async (course: PucCourse) => {
    if (togglingCourseId === course.id) return;
    setTogglingCourseId(course.id);
    try {
      const updated = await api<{ id: number; hidden: boolean }>(`/puc/courses/${course.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ hidden: !course.hidden }),
      });
      setCourses((prev) =>
        prev.map((c) => (c.id === updated.id ? { ...c, hidden: updated.hidden } : c))
      );
    } catch (err) {
      setInitError(extractApiError(err, 'Não foi possível atualizar a visibilidade do curso.'));
    } finally {
      setTogglingCourseId(null);
    }
  };

  const handleSaveAliases = async (courseId: number) => {
    if (savingAlias) return;
    setSavingAlias(true);
    try {
      const parsed = aliasInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await api<{ id: number; aliases: string[] }>(`/puc/courses/${courseId}`, {
        method: 'PATCH',
        body: JSON.stringify({ aliases: parsed }),
      });
      setCourses((prev) =>
        prev.map((c) => (c.id === updated.id ? { ...c, aliases: updated.aliases } : c))
      );
      setEditingAliasCourseId(null);
    } catch (err) {
      setInitError(extractApiError(err, 'Erro ao salvar apelidos do curso.'));
    } finally {
      setSavingAlias(false);
    }
  };

  const handleOpenAnnouncement = (ann: PucAnnouncement) => {
    setOpenAnnouncement(ann);
    if (!ann.read) {
      setAnnouncements((prev) =>
        prev.map((a) => (a.id === ann.id && a.courseId === ann.courseId ? { ...a, read: true } : a))
      );
      setUpcoming((prev) => ({
        ...prev,
        announcements: prev.announcements.map((a) =>
          a.id === ann.id && a.courseId === ann.courseId ? { ...a, read: true } : a
        ),
      }));
      api(`/puc/${ann.courseId}/announcements/${ann.id}/read`, { method: 'POST' }).catch(() => undefined);
    }
  };

  const MAX_AI_TURNS = 3;
  const [selectedAiCourseId, setSelectedAiCourseId] = useState<number | null>(null);
  const [editingInlineSigla, setEditingInlineSigla] = useState(false);
  const [inlineSiglaDraft, setInlineSiglaDraft] = useState('');
  const [savingInlineSigla, setSavingInlineSigla] = useState(false);
  const [draggingCourseId, setDraggingCourseId] = useState<number | null>(null);
  const latestCoursesRef = useRef<PucCourse[]>([]);
  const orderChangedDuringDragRef = useRef(false);

  useEffect(() => {
    latestCoursesRef.current = courses;
  }, [courses]);

  const persistCoursesOrder = (nextCourses: PucCourse[]) => {
    const orderedIds = nextCourses.map((c) => c.id);
    if (orderedIds.length === 0) return;
    void api('/puc/courses/order', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds }),
    }).catch(() => undefined);
  };

  const swapCourseToTarget = (draggedId: number, targetId: number) => {
    if (draggedId === targetId) return;
    setCourses((prev) => {
      const fromIdx = prev.findIndex((c) => c.id === draggedId);
      const toIdx = prev.findIndex((c) => c.id === targetId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      if ((prev[fromIdx].termName || 'Sem semestre') !== (prev[toIdx].termName || 'Sem semestre')) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      const withOrder = next.map((c, idx) => ({ ...c, sortOrder: idx }));
      latestCoursesRef.current = withOrder;
      orderChangedDuringDragRef.current = true;
      return withOrder;
    });
  };
  const aiTurnsUsed = chatHistory.filter((t) => !t.error).length;
  const aiLimitReached = aiTurnsUsed >= MAX_AI_TURNS;

  const getCourseSigla = (c: PucCourse): string => {
    const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'para', 'com', 'a', 'o', 'as', 'os', 'na', 'no']);
    const custom = (c.aliases || []).map((s) => s.trim()).filter(Boolean);
    if (custom.length > 0) {
      return custom[0].toUpperCase().slice(0, 10);
    }
    const autoShort = (c.autoAliases || [])
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 6 && !/\s/.test(s));
    if (autoShort.length > 0) {
      return autoShort[0].toUpperCase();
    }
    const words = c.name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^A-Za-z0-9]+/)
      .filter((w) => w.length > 0 && !STOP.has(w.toLowerCase()));
    const initials = words.map((w) => w[0].toUpperCase()).join('').slice(0, 5);
    return initials || c.name.slice(0, 4).toUpperCase();
  };

  const handleCommitInlineSigla = async (course: PucCourse, rawValue: string) => {
    setEditingInlineSigla(false);
    const cleaned = rawValue.trim().toUpperCase().slice(0, 10);
    const existingCustom = (course.aliases || []).map((s) => s.trim()).filter(Boolean);

    let nextAliases: string[];
    if (!cleaned) {
      if (existingCustom.length === 0) return;
      nextAliases = [];
    } else {
      if (existingCustom.length === 1 && existingCustom[0].toUpperCase() === cleaned) return;
      nextAliases = [cleaned];
    }

    setSavingInlineSigla(true);
    try {
      const updated = await api<{ id: number; aliases: string[] }>(`/puc/courses/${course.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ aliases: nextAliases }),
      });
      setCourses((prev) =>
        prev.map((c) => (c.id === updated.id ? { ...c, aliases: updated.aliases } : c))
      );
    } catch (err) {
      setInitError(extractApiError(err, 'Erro ao atualizar sigla da matéria.'));
    } finally {
      setSavingInlineSigla(false);
    }
  };

  const aiCoursePills = useMemo(() => {
    return courses
      .filter((c) => !c.hidden)
      .map((c) => ({ id: c.id, name: c.name, sigla: getCourseSigla(c) }));
  }, [courses]);

  const handleAskQuestion = async (questionText: string) => {
    const q = questionText.trim().slice(0, 400);
    if (!q || aiBusy || aiLimitReached) return;
    setAiBusy(true);
    setAiInput('');
    setAiOpen(true);

    const historyPayload = chatHistory
      .filter((t) => !t.loading && !t.error && t.answer)
      .slice(-(MAX_AI_TURNS - 1))
      .map((t) => ({ question: t.question, answer: t.answer as string }));

    const entryId = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setChatHistory((prev) => [...prev, { id: entryId, question: q, loading: true }]);

    try {
      const res = await api<{ answer: string; items: AskItemRef[] }>('/puc/ask', {
        method: 'POST',
        body: JSON.stringify({
          question: q,
          history: historyPayload,
          courseId: selectedAiCourseId ?? undefined,
        }),
      });
      setChatHistory((prev) =>
        prev.map((item) =>
          item.id === entryId ? { ...item, loading: false, answer: res.answer, items: res.items } : item
        )
      );
    } catch (err) {
      setChatHistory((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? { ...item, loading: false, error: extractApiError(err, 'Erro ao consultar a IA.') }
            : item
        )
      );
    } finally {
      setAiBusy(false);
    }
  };

  const triggerDownload = async (apiPath: string, key: string, openInNewTab = false) => {
    if (downloadingKey) return;
    setDownloadingKey(key);
    setDownloadError('');
    try {
      const { token } = await api<{ token: string }>('/puc/download-token', {
        method: 'POST',
        body: JSON.stringify({ path: apiPath }),
      });
      const url = `${apiPath}?dt=${encodeURIComponent(token)}`;
      if (openInNewTab) {
        window.open(url, '_blank', 'noopener');
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = '';
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (err) {
      setDownloadError(extractApiError(err, 'Não foi possível iniciar o download.'));
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleResolveExerciseDirect = async (ex: PucModuleExercise) => {
    if (resolvingExerciseIds[ex.id]) return;
    setResolvingExerciseIds((prev) => ({ ...prev, [ex.id]: true }));
    setDownloadError('');
    try {
      await api(`/puc/agent/assignments/${ex.courseId}/${ex.id}/force-generate`, {
        method: 'POST',
        body: JSON.stringify({ trigger: 'manual_force' }),
      });
      setSyncFeedback(`Resolvendo "${ex.title}" em segundo plano e enviando para o GitHub.`);
      api<PucModuleExercise[]>(`/puc/${ex.courseId}/module-exercises`)
        .then(setModuleExercises)
        .catch(() => undefined);
    } catch (err) {
      setDownloadError(extractApiError(err, 'Não foi possível iniciar a resolução automática.'));
    } finally {
      setResolvingExerciseIds((prev) => {
        const next = { ...prev };
        delete next[ex.id];
        return next;
      });
    }
  };

  const openInlinePdfPreview = async (apiPath: string, title: string) => {
    setPdfPreview({ title, downloadPath: apiPath, url: null, loading: true, error: '' });
    try {
      const { token } = await api<{ token: string }>('/puc/download-token', {
        method: 'POST',
        body: JSON.stringify({ path: apiPath }),
      });
      setPdfPreview({
        title,
        downloadPath: apiPath,
        url: `${apiPath}?dt=${encodeURIComponent(token)}&inline=1`,
        loading: false,
        error: '',
      });
    } catch (err) {
      setPdfPreview({
        title,
        downloadPath: apiPath,
        url: null,
        loading: false,
        error: extractApiError(err, 'Não foi possível carregar a pré-visualização do PDF.'),
      });
    }
  };

  const openSolutionMarkdownPreview = async (ex: PucModuleExercise) => {
    setSolutionPreview({
      courseId: ex.courseId,
      assignmentId: ex.id,
      title: ex.title,
      markdown: '',
      loading: true,
      error: '',
      copied: false,
    });
    try {
      const res = await api<{ deliverable?: { currentMarkdown?: string } | null }>(
        `/puc/assistant/deliverables/${ex.courseId}/${ex.id}`
      );
      const md = res.deliverable?.currentMarkdown || '';
      if (!md.trim()) {
        setSolutionPreview({
          courseId: ex.courseId,
          assignmentId: ex.id,
          title: ex.title,
          markdown: '',
          loading: false,
          error: 'Nenhuma solução em Markdown encontrada ainda para este exercício.',
          copied: false,
        });
        return;
      }
      setSolutionPreview({
        courseId: ex.courseId,
        assignmentId: ex.id,
        title: ex.title,
        markdown: md,
        loading: false,
        error: '',
        copied: false,
      });
    } catch (err) {
      setSolutionPreview({
        courseId: ex.courseId,
        assignmentId: ex.id,
        title: ex.title,
        markdown: '',
        loading: false,
        error: extractApiError(err, 'Não foi possível carregar a solução em Markdown.'),
        copied: false,
      });
    }
  };

  const handleOpenPage = async (courseId: number, slug: string) => {
    setLoadingPageSlug(slug);
    try {
      const detail = await api<PucPageDetail>(`/puc/${courseId}/pages/${encodeURIComponent(slug)}`);
      setOpenPage(detail);
    } catch (err) {
      setTabError(extractApiError(err, 'Não foi possível abrir a página.'));
    } finally {
      setLoadingPageSlug(null);
    }
  };

  const hiddenCount = useMemo(() => courses.filter((c) => c.hidden).length, [courses]);

  const groupedCourses = useMemo(() => {
    const filtered = showHidden ? courses : courses.filter((c) => !c.hidden);
    const map = new Map<string, PucCourse[]>();
    for (const c of filtered) {
      const key = c.termName || 'Sem semestre';
      const list = map.get(key) || [];
      list.push(c);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [courses, showHidden]);

  const selectedCourse = useMemo(
    () => courses.find((c) => c.id === selectedCourseId) || null,
    [courses, selectedCourseId]
  );

  const gradedModuleExercises = useMemo(
    () => moduleExercises.filter((ex) => ex.graded),
    [moduleExercises]
  );

  const ungradedModuleExercises = useMemo(
    () => moduleExercises.filter((ex) => !ex.graded),
    [moduleExercises]
  );

  const workAssignments = useMemo(
    () => assignments.filter(isDeliverableWorkAssignment),
    [assignments]
  );

  const displayCourseProjects = useMemo(() => {
    if (courseProjects.length === 0) return courseProjects;
    const assignedIds = new Set<number>();
    for (const proj of courseProjects) {
      for (const part of proj.parts) assignedIds.add(part.assignmentId);
    }

    const extraByProject = new Map<string, MultiPartProjectSummary['parts']>();
    for (const a of workAssignments) {
      if (assignedIds.has(a.id)) continue;
      const sig = extractProjectPartSignature(a.name);
      if (!sig) continue;

      let matchingProj = sig.prefix
        ? courseProjects.find((proj) =>
            proj.parts.some((p) => {
              const pSig = extractProjectPartSignature(p.name);
              return pSig && pSig.prefix && pSig.prefix === sig.prefix;
            })
          )
        : undefined;

      if (!matchingProj && sig.keyword) {
        const keywordMatches = courseProjects.filter((proj) =>
          proj.parts.some((p) => {
            const pSig = extractProjectPartSignature(p.name);
            return pSig && pSig.keyword === sig.keyword;
          })
        );
        if (keywordMatches.length === 1) {
          matchingProj = keywordMatches[0];
        }
      }
      if (!matchingProj) continue;

      const badge = statusBadgeInfo(a.deliveryStatus, a.score, a.pointsPossible, a.grade);
      const list = extraByProject.get(matchingProj.projectId) || [];
      list.push({
        assignmentId: a.id,
        name: a.name,
        order: sig.partNum,
        dependsOn: null,
        dueAt: a.dueAt,
        timelineState: a.deliveryStatus,
        timelineLabel: badge.label,
        deliverableStatus: a.deliverableStatus ?? null,
        score: a.score,
        pointsPossible: a.pointsPossible,
      });
      extraByProject.set(matchingProj.projectId, list);
      assignedIds.add(a.id);
    }

    if (extraByProject.size === 0) return courseProjects;

    return courseProjects.map((proj) => {
      const extras = extraByProject.get(proj.projectId);
      if (!extras || extras.length === 0) return proj;
      const merged = [...proj.parts, ...extras].sort((x, y) => {
        const sx = extractProjectPartSignature(x.name)?.partNum ?? x.order;
        const sy = extractProjectPartSignature(y.name)?.partNum ?? y.order;
        if (sx !== sy) return sx - sy;
        const dx = x.dueAt ? new Date(x.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        const dy = y.dueAt ? new Date(y.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        if (dx !== dy) return dx - dy;
        return x.name.localeCompare(y.name);
      });
      return {
        ...proj,
        parts: merged.map((part, idx) => ({ ...part, order: idx + 1 })),
      };
    });
  }, [courseProjects, workAssignments]);

  const multiPartProjectAssignmentIds = useMemo(() => {
    const ids = new Set<number>();
    for (const proj of displayCourseProjects) {
      for (const part of proj.parts) {
        ids.add(part.assignmentId);
      }
    }
    return ids;
  }, [displayCourseProjects]);

  const standaloneWorkAssignments = useMemo(
    () => workAssignments.filter((a) => !multiPartProjectAssignmentIds.has(a.id)),
    [workAssignments, multiPartProjectAssignmentIds]
  );

  const assignmentCounts = useMemo(() => {
    let pending = 0;
    let overdue = 0;
    let submitted = 0;
    for (const a of standaloneWorkAssignments) {
      if (a.deliveryStatus === 'pendente') pending += 1;
      else if (a.deliveryStatus === 'atrasado') overdue += 1;
      else if (a.deliveryStatus === 'entregue' || a.deliveryStatus === 'corrigido') submitted += 1;
    }
    return { pending, overdue, submitted, all: standaloneWorkAssignments.length };
  }, [standaloneWorkAssignments]);

  const filteredAssignments = useMemo(() => {
    const base = standaloneWorkAssignments.filter((a) => {
      if (assignmentFilter === 'pending') return a.deliveryStatus === 'pendente';
      if (assignmentFilter === 'overdue') return a.deliveryStatus === 'atrasado';
      if (assignmentFilter === 'submitted') {
        return a.deliveryStatus === 'entregue' || a.deliveryStatus === 'corrigido';
      }
      return true;
    });
    return [...base].sort((a, b) => {
      if (!a.dueAt && !b.dueAt) return a.name.localeCompare(b.name);
      if (!a.dueAt) return 1;
      if (!b.dueAt) return -1;
      return new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime();
    });
  }, [standaloneWorkAssignments, assignmentFilter]);

  const upcomingWorkAssignments = useMemo(
    () => upcoming.assignments.filter(isDeliverableWorkAssignment),
    [upcoming.assignments]
  );

  const quickCounts = useMemo(() => {
    let today = 0;
    let week = 0;
    let overdue = 0;
    let pending = 0;
    for (const a of upcomingWorkAssignments) {
      if (isDueTodaySaoPaulo(a.dueAt)) today += 1;
      if (isDueWithinDaysSaoPaulo(a.dueAt, 7)) week += 1;
      if (a.deliveryStatus === 'atrasado') overdue += 1;
      if (a.deliveryStatus === 'pendente') pending += 1;
    }
    return { today, week, overdue, pending };
  }, [upcomingWorkAssignments]);

  const quickFilteredUpcoming = useMemo(() => {
    if (!quickFilter) return [];
    return upcomingWorkAssignments.filter((a) => {
      if (quickFilter === 'today') return isDueTodaySaoPaulo(a.dueAt);
      if (quickFilter === 'week') return isDueWithinDaysSaoPaulo(a.dueAt, 7);
      if (quickFilter === 'overdue') return a.deliveryStatus === 'atrasado';
      if (quickFilter === 'pending') return a.deliveryStatus === 'pendente';
      return true;
    });
  }, [upcomingWorkAssignments, quickFilter]);

  useEffect(() => {
    setSimulatedScores({});
    setEditingGradeId(null);
    setEditingGradeDraft('');
  }, [selectedCourseId]);

  const hasSimulatedGrades = useMemo(
    () => Object.keys(simulatedScores).length > 0 || editingGradeId !== null,
    [simulatedScores, editingGradeId]
  );

  const courseGradesSummary = useMemo(() => {
    let earned = 0;
    let possible = 0;
    const rows = assignments.filter((a) => {
      const hasRecordedGrade =
        a.score !== null || (a.grade !== null && String(a.grade).trim() !== '');
      const hasPositivePoints = typeof a.pointsPossible === 'number' && a.pointsPossible > 0;
      return hasPositivePoints || hasRecordedGrade;
    });
    for (const a of rows) {
      const effectiveScore =
        typeof simulatedScores[a.id] === 'number' ? simulatedScores[a.id] : a.score;
      if (typeof effectiveScore === 'number') {
        earned += effectiveScore;
        if (typeof a.pointsPossible === 'number') {
          possible += a.pointsPossible;
        }
      }
    }
    const missingForPassing = Math.max(0, PUC_PASSING_GRADE - earned);
    const passed = earned >= PUC_PASSING_GRADE;
    const progressPct = Math.min(100, Math.max(0, (earned / PUC_PASSING_GRADE) * 100));
    return { rows, earned, possible, missingForPassing, passed, progressPct };
  }, [assignments, simulatedScores]);

  const startGradeSimulation = (a: PucAssignment) => {
    const currentVal =
      typeof simulatedScores[a.id] === 'number'
        ? simulatedScores[a.id]
        : typeof a.score === 'number'
          ? a.score
          : null;
    setEditingGradeId(a.id);
    setEditingGradeDraft(currentVal !== null ? formatGradeValue(currentVal) : '');
  };

  const applyGradeDraft = (a: PucAssignment, rawValue: string) => {
    const cleaned = rawValue.replace(/[^0-9.,]/g, '');
    setEditingGradeDraft(cleaned);
    const normalized = cleaned.replace(/,/g, '.').trim();
    if (!normalized) {
      setSimulatedScores((prev) => {
        if (!(a.id in prev)) return prev;
        const next = { ...prev };
        delete next[a.id];
        return next;
      });
      return;
    }
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    const clamped =
      typeof a.pointsPossible === 'number' && a.pointsPossible > 0
        ? Math.min(parsed, a.pointsPossible)
        : parsed;
    setSimulatedScores((prev) => ({ ...prev, [a.id]: clamped }));
  };

  const resetGradeSimulation = () => {
    setSimulatedScores({});
    setEditingGradeId(null);
    setEditingGradeDraft('');
  };

  const categorizedFiles = useMemo(
    () =>
      files.map((file) => ({
        file,
        category: categorizePucFile(file),
        ext: getFileExtension(file),
      })),
    [files]
  );

  const fileCategoryCounts = useMemo(() => {
    const counts: Record<FileCategoryKey, number> = {
      trabalhos: 0,
      entregas: 0,
      aulas: 0,
      exercicios: 0,
      provas: 0,
      codigo: 0,
      outros: 0,
    };
    for (const item of categorizedFiles) {
      counts[item.category] += 1;
    }
    return counts;
  }, [categorizedFiles]);

  const groupedFiles = useMemo(() => {
    const q = normalizeForMatch(fileSearch.trim());
    const filtered = categorizedFiles.filter(({ file, category }) => {
      if (fileCategoryFilter !== 'all' && category !== fileCategoryFilter) return false;
      if (!q) return true;
      const hay = normalizeForMatch(
        `${file.displayName} ${file.originPath} ${file.assignmentName || ''} ${FILE_CATEGORY_LABEL[category]}`
      );
      return hay.includes(q);
    });

    if (fileGroupMode === 'category') {
      const map = new Map<FileCategoryKey, typeof filtered>();
      for (const item of filtered) {
        const list = map.get(item.category) || [];
        list.push(item);
        map.set(item.category, list);
      }
      return FILE_CATEGORIES.filter((c) => (map.get(c.key)?.length || 0) > 0).map((c) => ({
        key: c.key,
        title: c.label,
        items: (map.get(c.key) || []).sort((a, b) =>
          a.file.displayName.localeCompare(b.file.displayName, 'pt-BR')
        ),
      }));
    }

    const map = new Map<string, typeof filtered>();
    for (const item of filtered) {
      const folder = item.file.originPath || 'Raiz';
      const list = map.get(folder) || [];
      list.push(item);
      map.set(folder, list);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'pt-BR'))
      .map(([folder, items]) => ({
        key: folder,
        title: folder,
        items: items.sort((a, b) => a.file.displayName.localeCompare(b.file.displayName, 'pt-BR')),
      }));
  }, [categorizedFiles, fileSearch, fileCategoryFilter, fileGroupMode]);

  const token = status?.token;
  const progress = status?.progress;
  const summary = status?.summary;
  const tokenExpiringSoonBanner = Boolean(
    token && token.daysRemaining !== null && token.daysRemaining <= 5
  );
  const showTokenBanner = Boolean(
    token &&
      (!token.configured ||
        token.expired ||
        token.expired401 ||
        token.decryptError ||
        tokenExpiringSoonBanner)
  );
  const tokenBannerTone = !token?.configured
    ? 'warn'
    : token.expired || token.expired401 || token.decryptError
      ? 'danger'
      : tokenExpiringSoonBanner
        ? 'warn'
        : 'ok';

  return (
    <div className={`puc-page${isMobile ? ' is-mobile' : ''}`}>
      {/* ---- Topo: Status do Token, Sync Leve/Completo e Progresso ---- */}
      <header className="puc-header">
        <div className="puc-header-main">
          <div>
            <h1 className="puc-title">PUC · Canvas</h1>
            <p className="puc-subtitle">
              {token?.configured && token.canvasUserName ? `${token.canvasUserName} · ` : ''}
              {status?.lastSync
                ? `Último sync (${status.lastSync.mode === 'full' ? 'completo' : 'leve'}): ${formatSaoPauloDateTime(
                    status.lastSync.finishedAt || status.lastSync.startedAt
                  )} · ${formatDurationMs(status.lastSync.durationMs)} (${status.lastSync.status})`
                : 'Nenhuma sincronização realizada ainda'}
            </p>
          </div>
          <div className="puc-header-actions">
            <button
              type="button"
              className={`btn ghost${aiOpen ? ' is-active-btn' : ''}`}
              onClick={() => setAiOpen((v) => !v)}
            >
              {aiOpen ? 'Fechar IA' : 'Perguntar à IA'}
            </button>
            <button
              type="button"
              className={`btn ghost${agentOpen ? ' is-active-btn' : ''}`}
              onClick={() => setAgentOpen((v) => !v)}
            >
              {agentOpen
                ? 'Fechar Agente'
                : agentBadge.activeJobs > 0
                  ? `Agente (${agentBadge.activeJobs} ativo)`
                  : agentBadge.enabled
                    ? agentBadge.paused
                      ? 'Agente (pausado)'
                      : 'Agente ●'
                    : 'Agente'}
            </button>
            <button
              type="button"
              className={`btn ghost${githubOpen ? ' is-active-btn' : ''}`}
              onClick={() => setGithubOpen((v) => !v)}
            >
              {githubOpen
                ? 'Fechar GitHub'
                : githubStatus?.expired || githubStatus?.authError || githubStatus?.expiringSoon
                  ? 'GitHub ⚠'
                  : 'GitHub'}
            </button>
            {token?.configured && !showTokenForm && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => setShowTokenForm(true)}
              >
                Trocar token
              </button>
            )}
            <button
              type="button"
              className="btn ghost"
              disabled={syncing || !token?.configured}
              onClick={() => void handleSync('full')}
              title="Atualiza também páginas, módulos e arquivos"
            >
              Sincronização completa
            </button>
            <button
              type="button"
              className="btn"
              disabled={syncing || !token?.configured}
              onClick={() => void handleSync('light')}
            >
              {syncing ? 'Sincronizando...' : 'Sincronizar agora'}
            </button>
          </div>
        </div>

        {/* Barra de progresso ao vivo do sync */}
        {syncing && (
          <div className="puc-sync-progress" role="status" aria-live="polite">
            <div className="puc-sync-progress-head">
              <span>
                {progress?.mode === 'full' ? 'Sync completo' : 'Sync leve'}:{' '}
                <strong>{progress?.stage || 'Iniciando...'}</strong>
                {progress?.currentCourse ? ` — ${progress.currentCourse}` : ''}
              </span>
              {progress && progress.totalCourses > 0 && (
                <span>
                  {progress.completedCourses}/{progress.totalCourses} cursos
                </span>
              )}
            </div>
            <div className="puc-progress-track">
              <div
                className="puc-progress-fill"
                style={{
                  width:
                    progress && progress.totalCourses > 0
                      ? `${Math.min(100, Math.round((progress.completedCourses / progress.totalCourses) * 100))}%`
                      : '20%',
                }}
              />
            </div>
          </div>
        )}

        {/* Contadores e filtros rápidos (Extra #2) */}
        {summary && token?.configured && (
          <div className="puc-quick-bar">
            <button
              type="button"
              className={`puc-quick-chip tone-warm${quickFilter === 'today' ? ' is-on' : ''}`}
              onClick={() => setQuickFilter((q) => (q === 'today' ? null : 'today'))}
            >
              Hoje <strong>{quickCounts.today}</strong>
            </button>
            <button
              type="button"
              className={`puc-quick-chip tone-accent${quickFilter === 'week' ? ' is-on' : ''}`}
              onClick={() => setQuickFilter((q) => (q === 'week' ? null : 'week'))}
            >
              Esta semana <strong>{quickCounts.week}</strong>
            </button>
            <button
              type="button"
              className={`puc-quick-chip tone-danger${quickFilter === 'overdue' ? ' is-on' : ''}`}
              onClick={() => setQuickFilter((q) => (q === 'overdue' ? null : 'overdue'))}
            >
              Atrasados <strong>{quickCounts.overdue}</strong>
            </button>
            <button
              type="button"
              className={`puc-quick-chip tone-muted${quickFilter === 'pending' ? ' is-on' : ''}`}
              onClick={() => setQuickFilter((q) => (q === 'pending' ? null : 'pending'))}
            >
              Pendentes <strong>{quickCounts.pending}</strong>
            </button>
            <button
              type="button"
              className={`puc-quick-chip tone-warm${showAwaitingReview ? ' is-on' : ''}`}
              onClick={() => setShowAwaitingReview((v) => !v)}
            >
              A verificar: <strong>{summary.awaitingReview ?? awaitingReviewItems.length}</strong>
            </button>
            <button
              type="button"
              className={`puc-quick-chip tone-ok${showReadyToSubmit ? ' is-on' : ''}`}
              onClick={() => setShowReadyToSubmit((v) => !v)}
              title="Entregas já salvas no GitHub que ainda faltam enviar manualmente no Canvas"
            >
              Prontas para enviar: <strong>{summary.readyToSubmit ?? readyToSubmitItems.length}</strong>
            </button>
            <span className="puc-quick-stat">
              Entregues/Corrigidos: <strong>{summary.submitted + summary.graded}</strong>
            </span>
          </div>
        )}

        {/* Banner do Token (só exibe quando não configurado, expirado ou faltando <= 5 dias) */}
        {showTokenBanner && token && (
          <div className={`puc-token-banner tone-${tokenBannerTone}`} role="status">
            <div className="puc-token-banner-text">
              {!token.configured && (
                <strong>Token do Canvas não configurado. Cole um token pessoal abaixo para começar.</strong>
              )}
              {token.configured && (token.expired401 || token.expired || token.decryptError) && (
                <strong>
                  {token.decryptError
                    ? 'Não foi possível ler o token salvo (ENCRYPTION_KEY alterada). Cole um novo token.'
                    : 'Token expirado, cole um novo.'}
                </strong>
              )}
              {token.configured && !token.expired && !token.expired401 && !token.decryptError && (
                <span>
                  Atenção:{' '}
                  <strong>
                    Token expira em {Math.max(0, token.daysRemaining ?? 0)} dia
                    {token.daysRemaining === 1 ? '' : 's'}
                  </strong>
                  {token.canvasUserName ? ` · ${token.canvasUserName}` : ''}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Alerta de expiração/erro do token GitHub */}
        {githubStatus?.configured &&
          (githubStatus.expired || githubStatus.authError || githubStatus.expiringSoon) && (
            <div
              className={`puc-token-banner tone-${
                githubStatus.expired || githubStatus.authError ? 'danger' : 'warn'
              }`}
              role="status"
            >
              <div className="puc-item-head">
                <strong>
                  {githubStatus.authError
                    ? `GitHub retornou HTTP ${githubStatus.authError}. Atualize o token fine-grained na aba GitHub.`
                    : githubStatus.expired
                      ? 'Token do GitHub expirado. Cole um novo token para continuar publicando entregas.'
                      : `Token do GitHub expira em ${Math.max(0, githubStatus.daysRemaining ?? 0)} dia(s).`}
                </strong>
                <button
                  type="button"
                  className="puc-hide-btn"
                  onClick={() => setGithubOpen(true)}
                >
                  Configurar GitHub
                </button>
              </div>
            </div>
          )}

        {/* Formulário de Token */}
        {showTokenForm && (
          <form className="puc-token-form" onSubmit={(e) => void handleSaveToken(e)}>
            <label htmlFor="puc-canvas-token">
              Token de acesso pessoal do Canvas (PUC Minas → Conta → Configurações → Novo token de acesso):
            </label>
            <div className="puc-token-form-row">
              <input
                id="puc-canvas-token"
                type="password"
                autoComplete="off"
                placeholder="Cole o token do Canvas aqui..."
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                disabled={savingToken}
              />
              <button type="submit" className="btn" disabled={savingToken || !tokenInput.trim()}>
                {savingToken ? 'Validando...' : 'Salvar'}
              </button>
              {token?.configured && !token.expired && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setShowTokenForm(false)}
                >
                  Cancelar
                </button>
              )}
            </div>
          </form>
        )}

        {tokenMessage && (
          <p className={`puc-feedback ${tokenMessage.kind === 'err' ? 'is-error' : 'is-ok'}`} role="alert">
            {tokenMessage.text}
          </p>
        )}
        {syncFeedback && <p className="puc-feedback">{syncFeedback}</p>}
        {activeGenerations.length > 0 && (
          <div className="puc-feedback is-ok" role="status" aria-live="polite">
            {activeGenerations.map((job) => (
              <div
                key={job.jobId}
                className="puc-item-head"
                style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
              >
                <span>
                  <strong>Gerando entrega em segundo plano:</strong> {job.assignmentName}
                  {job.stage ? ` · ${job.stage}` : ''}
                </span>
                <button
                  type="button"
                  className="puc-hide-btn"
                  onClick={() => {
                    setCompletedBgNotice(null);
                    setAssistantTarget({ courseId: job.courseId, assignmentId: job.assignmentId });
                  }}
                >
                  Abrir assistente
                </button>
              </div>
            ))}
          </div>
        )}
        {completedBgNotice && (
          <div className="puc-feedback is-ok" role="status">
            <div className="puc-item-head" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span>
                <strong>Geração em segundo plano finalizada:</strong> {completedBgNotice.assignmentName}
              </span>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="puc-hide-btn"
                  onClick={() => {
                    const target = completedBgNotice;
                    setCompletedBgNotice(null);
                    setAssistantTarget({
                      courseId: target.courseId,
                      assignmentId: target.assignmentId,
                    });
                  }}
                >
                  Abrir entrega
                </button>
                <button
                  type="button"
                  className="puc-hide-btn"
                  onClick={() => setCompletedBgNotice(null)}
                >
                  Dispensar
                </button>
              </div>
            </div>
          </div>
        )}
        {downloadError && (
          <p className="puc-feedback is-error" role="alert">
            {downloadError}
          </p>
        )}
        {initError && (
          <div className="puc-feedback is-error" role="alert">
            {initError}{' '}
            <button type="button" className="btn ghost" onClick={() => void loadBaseData()}>
              Tentar novamente
            </button>
          </div>
        )}
      </header>

      {/* ---- Tela / Aba Agente de Automação PUC ---- */}
      {agentOpen && (
        <PucAgentPanel
          onOpenDeliverable={(cid, aid) => {
            setAssistantTarget({ courseId: cid, assignmentId: aid });
          }}
          onStatusChanged={(next) =>
            setAgentBadge((prev) =>
              prev.enabled === next.enabled &&
              prev.paused === next.paused &&
              prev.activeJobs === next.activeJobs
                ? prev
                : next
            )
          }
          onClose={() => setAgentOpen(false)}
        />
      )}

      {/* ---- Tela / Painel GitHub Privado ---- */}
      {githubOpen && (
        <PucGithubConfigPanel
          status={githubStatus}
          onSaved={(next) => setGithubStatus(next)}
          onClose={() => setGithubOpen(false)}
        />
      )}

      {/* ---- Caixa de Perguntas com IA (Req #4) ---- */}
      {aiOpen && (
        <section className="puc-ai-box" aria-label="Assistente IA da PUC">
          <div className="puc-ai-head" style={{ flexWrap: 'wrap', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <strong>
                Perguntar sobre seus cursos (IA)
                {aiTurnsUsed > 0 && (
                  <span className="puc-muted" style={{ fontWeight: 400, marginLeft: 8, fontSize: '0.85em' }}>
                    ({aiTurnsUsed}/{MAX_AI_TURNS} perguntas)
                  </span>
                )}
              </strong>
              {aiCoursePills.length > 0 && (
                <div
                  role="group"
                  aria-label="Filtrar por matéria (opcional)"
                  style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, marginLeft: 4 }}
                >
                  {aiCoursePills.map((c) => {
                    const active = selectedAiCourseId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        title={`${c.name}${active ? ' (filtro ativo — clique para remover)' : ' (clique para filtrar)'}`}
                        disabled={aiBusy}
                        onClick={() => setSelectedAiCourseId((prev) => (prev === c.id ? null : c.id))}
                        style={{
                          fontSize: '0.73rem',
                          lineHeight: 1.2,
                          letterSpacing: '0.03em',
                          padding: '2px 8px',
                          borderRadius: 999,
                          border: active ? '1px solid var(--accent, #6366f1)' : '1px solid rgba(255,255,255,0.28)',
                          background: active ? 'rgba(99,102,241,0.24)' : 'rgba(255,255,255,0.06)',
                          color: 'inherit',
                          fontWeight: active ? 700 : 600,
                          cursor: 'pointer',
                          opacity: active ? 1 : 0.92,
                        }}
                      >
                        {c.sigla}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {chatHistory.length > 0 && (
              <button type="button" className="puc-hide-btn" onClick={() => setChatHistory([])}>
                Nova conversa
              </button>
            )}
          </div>
          <div className="puc-ai-suggestions">
            {SUGGESTED_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                className="puc-suggestion-chip"
                disabled={aiBusy || aiLimitReached}
                onClick={() => void handleAskQuestion(q)}
              >
                {q}
              </button>
            ))}
          </div>
          {chatHistory.length > 0 && (
            <div className="puc-ai-history">
              {chatHistory.map((entry) => (
                <div key={entry.id} className="puc-ai-turn">
                  <div className="puc-ai-q">Você: {entry.question}</div>
                  {entry.loading ? (
                    <div className="puc-ai-a puc-muted">Consultando seus dados no Canvas...</div>
                  ) : entry.error ? (
                    <div className="puc-ai-a is-error">{entry.error}</div>
                  ) : (
                    <div className="puc-ai-a">
                      <div className="puc-ai-answer-text">{entry.answer}</div>
                      {entry.items && entry.items.length > 0 && (
                        <div className="puc-ai-refs">
                          {entry.items.map((ref, idx) =>
                            ref.htmlUrl ? (
                              <a
                                key={`${ref.title}-${idx}`}
                                href={ref.htmlUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="puc-ai-ref-link"
                              >
                                Abrir no Canvas: {ref.title}
                              </a>
                            ) : null
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {aiLimitReached ? (
            <div className="puc-ai-form" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="puc-muted">
                Limite de {MAX_AI_TURNS} perguntas por conversa atingido. Inicie uma nova conversa para continuar.
              </span>
              <button type="button" className="btn" onClick={() => setChatHistory([])}>
                Nova conversa
              </button>
            </div>
          ) : (
            <form
              className="puc-ai-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleAskQuestion(aiInput);
              }}
            >
              <input
                type="text"
                maxLength={400}
                placeholder={
                  aiTurnsUsed > 0
                    ? `Continue a conversa (pergunta ${aiTurnsUsed + 1} de ${MAX_AI_TURNS})...`
                    : 'Ex.: "O que falta entregar de IHC?" ou "Quando é a prova de AED?"'
                }
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
                disabled={aiBusy}
              />
              <button type="submit" className="btn" disabled={aiBusy || !aiInput.trim()}>
                {aiBusy ? 'Consultando...' : 'Perguntar'}
              </button>
            </form>
          )}
        </section>
      )}

      {/* ---- Painel de Entregas Prontas para Enviar no Canvas ---- */}
      {showReadyToSubmit && (
        <section className="puc-card">
          <div className="puc-item-head">
            <h2 className="puc-section-title">Prontas para enviar no Canvas ({readyToSubmitItems.length})</h2>
            <button type="button" className="puc-hide-btn" onClick={() => setShowReadyToSubmit(false)}>
              Fechar
            </button>
          </div>
          {readyToSubmitItems.length === 0 ? (
            <p className="puc-empty">Nenhuma entrega gerada aguardando envio manual no Canvas.</p>
          ) : (
            <ul className="puc-list">
              {readyToSubmitItems.map((item) => (
                <li
                  key={`${item.courseId}-${item.assignmentId}`}
                  className="puc-list-item is-clickable puc-ready-to-submit"
                  onClick={() => setAssistantTarget({ courseId: item.courseId, assignmentId: item.assignmentId })}
                >
                  <div className="puc-item-head">
                    <span className="puc-course-chip">{item.courseName}</span>
                    <div className="puc-assignment-actions">
                      <span className="puc-badge tone-ok">Entrega gerada</span>
                      <span className="puc-badge tone-warm">Pronto para enviar</span>
                    </div>
                  </div>
                  <strong className="puc-item-title">{item.assignmentName}</strong>
                  <div className="puc-item-meta">
                    <span>Prazo: {formatSaoPauloDateTime(item.dueAt)}</span>
                    {item.githubUrl && (
                      <a
                        href={item.githubUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Ver no GitHub {item.version ? `(v${item.version})` : ''}
                      </a>
                    )}
                    {item.htmlUrl && (
                      <a
                        href={item.htmlUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Enviar no Canvas →
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ---- Painel de Entregas Aguardando Revisão ---- */}
      {showAwaitingReview && (
        <section className="puc-card">
          <div className="puc-item-head">
            <h2 className="puc-section-title">Entregas aguardando revisão</h2>
            <button type="button" className="puc-hide-btn" onClick={() => setShowAwaitingReview(false)}>
              Fechar
            </button>
          </div>
          {awaitingReviewItems.length === 0 ? (
            <p className="puc-empty">Nenhuma entrega aguardando revisão no momento.</p>
          ) : (
            <ul className="puc-list">
              {awaitingReviewItems.map((item) => (
                <li
                  key={`${item.courseId}-${item.assignmentId}`}
                  className="puc-list-item is-clickable"
                  onClick={() => setAssistantTarget({ courseId: item.courseId, assignmentId: item.assignmentId })}
                >
                  <div className="puc-item-head">
                    <span className="puc-course-chip">{item.courseName}</span>
                    <span className="puc-badge tone-warm">{item.statusLabel}</span>
                  </div>
                  <strong className="puc-item-title">{item.assignmentName}</strong>
                  <div className="puc-item-meta">
                    {item.pendingPlaceholdersCount > 0 && (
                      <span>{item.pendingPlaceholdersCount} [PREENCHER] pendente(s)</span>
                    )}
                    <span>Atualizada: {formatSaoPauloDateTime(item.updatedAt)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ---- Painel de Filtro Rápido Selecionado (Extra #2) ---- */}
      {quickFilter && (
        <section className="puc-card">
          <div className="puc-item-head">
            <h2 className="puc-section-title">
              {quickFilter === 'today' && 'Entregas de hoje'}
              {quickFilter === 'week' && 'Entregas desta semana'}
              {quickFilter === 'overdue' && 'Trabalhos atrasados'}
              {quickFilter === 'pending' && 'Trabalhos pendentes'}
            </h2>
            <button type="button" className="puc-hide-btn" onClick={() => setQuickFilter(null)}>
              Fechar filtro
            </button>
          </div>
          {quickFilteredUpcoming.length === 0 ? (
            <p className="puc-empty">Nenhum trabalho encontrado para este filtro.</p>
          ) : (
            <ul className="puc-list">
              {quickFilteredUpcoming.map((a) => {
                const badge = statusBadgeInfo(a.deliveryStatus, a.score, a.pointsPossible, a.grade);
                return (
                  <li
                    key={`${a.courseId}-${a.id}`}
                    className="puc-list-item is-clickable"
                    onClick={() => setOpenAssignment(a)}
                  >
                    <div className="puc-item-head">
                      <span className="puc-course-chip">{a.courseName}</span>
                      <span className={`puc-badge tone-${badge.tone}`}>{badge.label}</span>
                    </div>
                    <strong className="puc-item-title">{a.name}</strong>
                    <div className="puc-item-meta">
                      <span>Prazo: {formatSaoPauloDateTime(a.dueAt)}</span>
                      {a.pointsPossible !== null && <span>{formatGradeValue(a.pointsPossible)} pts</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {loadingInit ? (
        <div className="puc-state">Carregando dados da PUC...</div>
      ) : isMobile && !mobileShowCourses ? (
        /* ---- SHELL MOBILE: Matérias (grid de cursos) e Avisos ---- */
        <div className="puc-mobile-summary">
          {(() => {
            const visibleCoursesCount = courses.filter((c) => !c.hidden).length;
            const unreadCount = upcoming.announcements.filter((a) => !a.read).length;

            return (
              <>
                <nav className="puc-mobile-tabs" role="tablist" aria-label="Navegação PUC Mobile">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mobileTab === 'materias'}
                    className={`puc-mobile-tab${mobileTab === 'materias' ? ' is-active' : ''}`}
                    onClick={() => setMobileTab('materias')}
                  >
                    <span>Matérias</span>
                    <em className="puc-mobile-tab-badge">{visibleCoursesCount}</em>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mobileTab === 'avisos'}
                    className={`puc-mobile-tab${mobileTab === 'avisos' ? ' is-active' : ''}`}
                    onClick={() => setMobileTab('avisos')}
                  >
                    <span>Avisos</span>
                    {unreadCount > 0 && (
                      <em className="puc-mobile-tab-badge is-accent">{unreadCount}</em>
                    )}
                  </button>
                </nav>

                {mobileTab === 'materias' && (
                  <div className="puc-mobile-courses-wrap">
                    {hiddenCount > 0 && (
                      <div className="puc-courses-toolbar">
                        <label className="puc-hidden-toggle">
                          <input
                            type="checkbox"
                            checked={showHidden}
                            onChange={(e) => setShowHidden(e.target.checked)}
                          />
                          <span>Mostrar ocultos ({hiddenCount})</span>
                        </label>
                      </div>
                    )}
                    {groupedCourses.length === 0 ? (
                      <div className="puc-state">
                        {courses.length === 0
                          ? 'Nenhum curso encontrado. Salve o token e clique em "Sincronizar agora".'
                          : 'Todos os cursos estão ocultos.'}
                      </div>
                    ) : (
                      groupedCourses.map(([termName, termCourses]) => (
                        <section key={termName} className="puc-mobile-term-section">
                          <h2 className="puc-term-title">{termName}</h2>
                          <div className="puc-mobile-courses-grid">
                            {termCourses.map((course) => {
                              const allAliases =
                                course.aliases && course.aliases.length > 0
                                  ? course.aliases
                                  : course.autoAliases || [];
                              const shortCode = allAliases[0] || course.name.split(/\s+-\s+/)[0].slice(0, 12);
                              return (
                                <button
                                  key={course.id}
                                  type="button"
                                  className={`puc-mobile-course-tile${course.id === selectedCourseId ? ' is-selected' : ''}${course.hidden ? ' is-hidden' : ''}`}
                                  onClick={() => {
                                    setSelectedCourseId(course.id);
                                    setOpenPage(null);
                                    setMobileShowCourses(true);
                                  }}
                                >
                                  <div className="puc-mobile-course-tile-head">
                                    <span className="puc-mobile-course-code">{shortCode}</span>
                                    <span className="puc-mobile-course-chevron" aria-hidden="true">›</span>
                                  </div>
                                  <strong className="puc-mobile-course-title">{course.name}</strong>
                                  <div className="puc-mobile-course-pills">
                                    <span>{course.assignmentsCount} trab</span>
                                    <span>{course.filesCount} arq</span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </section>
                      ))
                    )}
                  </div>
                )}

                {mobileTab === 'avisos' && (
                  <section className="puc-card">
                    <h2 className="puc-section-title">Avisos recentes</h2>
                    {upcoming.announcements.length === 0 ? (
                      <p className="puc-empty">Nenhum aviso recente.</p>
                    ) : (
                      <ul className="puc-list">
                        {upcoming.announcements.slice(0, 12).map((a) => (
                          <li
                            key={`${a.courseId}-${a.id}`}
                            className={`puc-list-item is-clickable${!a.read ? ' is-unread' : ''}`}
                            onClick={() => handleOpenAnnouncement(a)}
                          >
                            <div className="puc-item-head">
                              <span className="puc-course-chip">{a.courseName}</span>
                              <span className="puc-muted">
                                {!a.read ? '● Novo · ' : ''}
                                {formatSaoPauloDateTime(a.postedAt)}
                              </span>
                            </div>
                            <strong className="puc-item-title">{a.title}</strong>
                            {a.message && (
                              <p className="puc-announcement-preview">
                                {stripHtml(a.message).slice(0, 160)}
                                {stripHtml(a.message).length > 160 ? '…' : ''}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </>
            );
          })()}
        </div>
      ) : (
        /* ---- SHELL WEB / TABLET (ou Mobile no detalhe da matéria): Versão Completa ---- */
        <div className={`puc-layout${isMobile ? ' is-mobile-detail' : ''}`}>
          {isMobile && (
            <button
              type="button"
              className="btn ghost puc-mobile-back"
              onClick={() => {
                setMobileShowCourses(false);
                setMobileTab('materias');
              }}
            >
              ← Todas as matérias
            </button>
          )}

          {/* Coluna Esquerda: Cursos agrupados por semestre (oculta no mobile quando detalhe aberto) */}
          {!isMobile && (
          <aside className="puc-courses-col">
            {hiddenCount > 0 && (
              <div className="puc-courses-toolbar">
                <label className="puc-hidden-toggle">
                  <input
                    type="checkbox"
                    checked={showHidden}
                    onChange={(e) => setShowHidden(e.target.checked)}
                  />
                  <span>Mostrar ocultos ({hiddenCount})</span>
                </label>
              </div>
            )}

            {groupedCourses.length === 0 ? (
              <div className="puc-state">
                {courses.length === 0
                  ? 'Nenhum curso encontrado. Salve o token e clique em "Sincronizar agora".'
                  : 'Todos os cursos estão ocultos.'}
              </div>
            ) : (
              groupedCourses.map(([termName, termCourses]) => (
                <section key={termName} className="puc-term-group">
                  <h2 className="puc-term-title">{termName}</h2>
                  <ul className="puc-course-list">
                    {termCourses.map((course) => {
                      const active = course.id === selectedCourseId;
                      const isDragging = draggingCourseId === course.id;
                      const allAliases =
                        course.aliases && course.aliases.length > 0
                          ? course.aliases
                          : course.autoAliases || [];
                      return (
                        <li
                          key={course.id}
                          data-course-id={course.id}
                          className={`puc-course-card${active ? ' is-selected' : ''}${course.hidden ? ' is-hidden' : ''}${isDragging ? ' is-reordering' : ''}`}
                        >
                          <div className="puc-course-card-top">
                            <button
                              type="button"
                              className="puc-course-select"
                              onClick={() => {
                                setSelectedCourseId(course.id);
                                setOpenPage(null);
                              }}
                            >
                              <strong className="puc-course-name">{course.name}</strong>
                              <span className="puc-course-counts puc-course-counts-desktop">
                                {course.filesCount} arq · {course.assignmentsCount} trab
                                {allAliases.length > 0 ? ` · ${allAliases.join(', ')}` : ''}
                              </span>
                              <span className="puc-course-counts puc-course-counts-mobile">
                                {(() => {
                                  const earned = Number(course.earnedPoints ?? 0);
                                  const missing = Math.max(0, PUC_PASSING_GRADE - earned);
                                  const fmt = (n: number) =>
                                    Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
                                  return `${fmt(earned)} pts - (${fmt(missing)}/${PUC_PASSING_GRADE})`;
                                })()}
                              </span>
                            </button>
                            <div className="puc-course-actions">
                              <button
                                type="button"
                                className="puc-hide-btn"
                                title={course.hidden ? 'Mostrar curso no sync' : 'Ocultar curso'}
                                disabled={togglingCourseId === course.id}
                                onClick={() => void handleToggleHidden(course)}
                              >
                                {course.hidden ? 'Mostrar' : 'Ocultar'}
                              </button>
                              <button
                                type="button"
                                className="puc-hide-btn puc-drag-handle"
                                title="Segure e arraste para reordenar"
                                aria-label={`Arrastar para reordenar ${course.name}`}
                                onPointerDown={(e) => {
                                  if (e.button !== 0) return;
                                  e.stopPropagation();
                                  e.currentTarget.setPointerCapture(e.pointerId);
                                  orderChangedDuringDragRef.current = false;
                                  setDraggingCourseId(course.id);
                                }}
                                onPointerMove={(e) => {
                                  if (draggingCourseId !== course.id) return;
                                  e.stopPropagation();
                                  const under = document.elementFromPoint(e.clientX, e.clientY);
                                  const card = under?.closest('li[data-course-id]') as HTMLElement | null;
                                  const targetId = card ? Number(card.dataset.courseId) : NaN;
                                  if (Number.isSafeInteger(targetId) && targetId > 0 && targetId !== course.id) {
                                    swapCourseToTarget(course.id, targetId);
                                  }
                                }}
                                onPointerUp={(e) => {
                                  if (draggingCourseId !== course.id) return;
                                  e.stopPropagation();
                                  setDraggingCourseId(null);
                                  if (orderChangedDuringDragRef.current) {
                                    orderChangedDuringDragRef.current = false;
                                    persistCoursesOrder(latestCoursesRef.current);
                                  }
                                }}
                                onPointerCancel={() => {
                                  setDraggingCourseId(null);
                                  if (orderChangedDuringDragRef.current) {
                                    orderChangedDuringDragRef.current = false;
                                    persistCoursesOrder(latestCoursesRef.current);
                                  }
                                }}
                              >
                                <svg
                                  aria-hidden="true"
                                  width="14"
                                  height="14"
                                  viewBox="0 0 16 16"
                                  fill="currentColor"
                                >
                                  <circle cx="5.5" cy="3.5" r="1.3" />
                                  <circle cx="10.5" cy="3.5" r="1.3" />
                                  <circle cx="5.5" cy="8" r="1.3" />
                                  <circle cx="10.5" cy="8" r="1.3" />
                                  <circle cx="5.5" cy="12.5" r="1.3" />
                                  <circle cx="10.5" cy="12.5" r="1.3" />
                                </svg>
                              </button>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))
            )}
          </aside>
          )}

          {/* Coluna Direita: Detalhes do Curso */}
          <section className="puc-detail-col">
            {!selectedCourse ? (
              <div className="puc-state">
                Selecione um curso ao lado para ver trabalhos, avisos, notas, páginas e arquivos.
              </div>
            ) : (
              <>
                <div className="puc-detail-header">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <span className="puc-course-chip">{selectedCourse.termName}</span>
                      {editingInlineSigla ? (
                        <input
                          type="text"
                          autoFocus
                          maxLength={10}
                          aria-label="Editar sigla da matéria"
                          placeholder="Sigla"
                          value={inlineSiglaDraft}
                          onChange={(e) => setInlineSiglaDraft(e.target.value.toUpperCase())}
                          onBlur={() => void handleCommitInlineSigla(selectedCourse, inlineSiglaDraft)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.currentTarget.blur();
                            } else if (e.key === 'Escape') {
                              setEditingInlineSigla(false);
                            }
                          }}
                          style={{
                            width: Math.max(46, inlineSiglaDraft.length * 9 + 18),
                            fontSize: '0.72rem',
                            lineHeight: 1.2,
                            padding: '2px 7px',
                            borderRadius: 999,
                            border: '1px solid var(--accent, #6366f1)',
                            background: 'rgba(99,102,241,0.12)',
                            color: 'inherit',
                            fontWeight: 600,
                            outline: 'none',
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          disabled={savingInlineSigla}
                          title="Clique para editar a sigla da matéria (salva automaticamente)"
                          onClick={() => {
                            setInlineSiglaDraft(getCourseSigla(selectedCourse));
                            setEditingInlineSigla(true);
                          }}
                          style={{
                            fontSize: '0.73rem',
                            lineHeight: 1.2,
                            letterSpacing: '0.03em',
                            padding: '2px 8px',
                            borderRadius: 999,
                            border: '1px dashed rgba(255,255,255,0.34)',
                            background: 'rgba(255,255,255,0.06)',
                            color: 'inherit',
                            fontWeight: 600,
                            cursor: 'text',
                            opacity: savingInlineSigla ? 0.5 : 0.94,
                          }}
                        >
                          {getCourseSigla(selectedCourse)}
                        </button>
                      )}
                    </div>
                    <h2 className="puc-detail-title">{selectedCourse.name}</h2>
                  </div>
                  <div className="puc-detail-header-actions">
                    <label className="puc-hidden-toggle" title="Quando desligado, o botão de geração com IA some neste curso">
                      <input
                        type="checkbox"
                        checked={selectedCourse.aiAllowed !== false}
                        disabled={togglingAiCourseId === selectedCourse.id}
                        onChange={() => void handleToggleAiAllowed(selectedCourse)}
                      />
                      <span>IA permitida</span>
                    </label>
                    <button
                      type="button"
                      className="btn ghost"
                      disabled={downloadingKey !== null}
                      onClick={() =>
                        void triggerDownload(
                          `/api/puc/${selectedCourse.id}/download.zip`,
                          `course-${selectedCourse.id}`
                        )
                      }
                    >
                      {downloadingKey === `course-${selectedCourse.id}`
                        ? 'Preparando ZIP...'
                        : 'Baixar curso (ZIP)'}
                    </button>
                  </div>
                </div>

                <div className="seg puc-tabs" role="tablist" aria-label="Seções do curso">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'assignments'}
                    className={activeTab === 'assignments' ? 'on' : ''}
                    onClick={() => setActiveTab('assignments')}
                  >
                    Trabalhos (
                    {activeTab === 'assignments' || activeTab === 'grades'
                      ? workAssignments.length + moduleExercises.length
                      : selectedCourse.assignmentsCount}
                    )
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'announcements'}
                    className={activeTab === 'announcements' ? 'on' : ''}
                    onClick={() => setActiveTab('announcements')}
                  >
                    Avisos ({selectedCourse.announcementsCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'grades'}
                    className={activeTab === 'grades' ? 'on' : ''}
                    onClick={() => setActiveTab('grades')}
                  >
                    Notas
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'pages'}
                    className={activeTab === 'pages' ? 'on' : ''}
                    onClick={() => setActiveTab('pages')}
                  >
                    Páginas ({selectedCourse.pagesCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'files'}
                    className={activeTab === 'files' ? 'on' : ''}
                    onClick={() => setActiveTab('files')}
                  >
                    Arquivos ({selectedCourse.filesCount})
                  </button>
                </div>

                <div className="puc-tab-panel">
                  {tabLoading ? (
                    <div className="puc-state">Carregando...</div>
                  ) : tabError ? (
                    <div className="puc-feedback is-error" role="alert">
                      {tabError}
                    </div>
                  ) : activeTab === 'assignments' ? (
                    <>
                      <div className="puc-filter-row">
                        <button
                          type="button"
                          className={`puc-filter-pill${assignmentFilter === 'pending' ? ' is-on' : ''}`}
                          onClick={() => setAssignmentFilter('pending')}
                        >
                          Pendentes ({assignmentCounts.pending})
                        </button>
                        <button
                          type="button"
                          className={`puc-filter-pill${assignmentFilter === 'overdue' ? ' is-on' : ''}`}
                          onClick={() => setAssignmentFilter('overdue')}
                        >
                          Atrasados ({assignmentCounts.overdue})
                        </button>
                        <button
                          type="button"
                          className={`puc-filter-pill${assignmentFilter === 'submitted' ? ' is-on' : ''}`}
                          onClick={() => setAssignmentFilter('submitted')}
                        >
                          Entregues ({assignmentCounts.submitted})
                        </button>
                        <button
                          type="button"
                          className={`puc-filter-pill${assignmentFilter === 'all' ? ' is-on' : ''}`}
                          onClick={() => setAssignmentFilter('all')}
                        >
                          Todos ({assignmentCounts.all})
                        </button>
                      </div>

                      {/* Projetos multi-parte detectados no curso */}
                      {displayCourseProjects.length > 0 && (
                        <div className="puc-projects-strip">
                          {displayCourseProjects.map((proj) => (
                            <section key={proj.projectId} className="puc-timeline-card">
                              <div className="puc-item-head">
                                <strong>Projeto multi-parte: {proj.title}</strong>
                                <span className="puc-muted">{proj.parts.length} parte(s)</span>
                              </div>
                              <div className="puc-timeline-steps">
                                {proj.parts.map((part) => (
                                  <button
                                    key={part.assignmentId}
                                    type="button"
                                    className="puc-timeline-step"
                                    onClick={() =>
                                      setAssistantTarget({
                                        courseId: proj.courseId,
                                        assignmentId: part.assignmentId,
                                      })
                                    }
                                  >
                                    <div className="puc-item-head">
                                      <span className="puc-muted">Parte {part.order}</span>
                                      <span className="puc-badge tone-accent">{part.timelineLabel}</span>
                                    </div>
                                    <strong className="puc-timeline-step-title">{part.name}</strong>
                                    <span className="puc-muted">
                                      Prazo: {formatSaoPauloDateTime(part.dueAt)}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </section>
                          ))}
                        </div>
                      )}

                      {/* Exercícios em papel / presenciais vindos dos módulos do Canvas (separados em pontuados e não pontuados, ambos minimizados) */}
                      {[
                        {
                          key: 'graded',
                          label: 'Exercícios pontuados',
                          items: gradedModuleExercises,
                        },
                        {
                          key: 'ungraded',
                          label: 'Exercícios não pontuados',
                          items: ungradedModuleExercises,
                        },
                      ]
                        .filter((group) => group.items.length > 0)
                        .map((group) => (
                          <details key={group.key} className="puc-exercises-group">
                            <summary className="puc-exercises-summary">
                              <span className="puc-exercises-summary-left">
                                <strong>{group.label}</strong>
                                <span className="puc-badge tone-muted">{group.items.length}</span>
                              </span>
                              <span className="puc-muted puc-exercises-chevron">▾</span>
                            </summary>
                            <ul className="puc-list puc-exercises-list">
                              {group.items.map((ex) => {
                                const delivBadge = ex.deliverableStatus
                                  ? getDeliverableBadge(ex.deliverableStatus)
                                  : null;
                                const hasGeneratedPdf =
                                  ex.deliverableStatus === 'entrega_gerada' ||
                                  ex.deliverableStatus === 'validada' ||
                                  ex.deliverableStatus === 'enviado_a_verificar';
                                const hasSolution = Boolean(ex.deliverableStatus);
                                const exercisePdfPath = `/api/puc/files/${ex.fileId}/download`;
                                const downloadPdfPath = hasGeneratedPdf
                                  ? `/api/puc/assistant/deliverables/${ex.courseId}/${ex.id}/export.pdf`
                                  : exercisePdfPath;
                                return (
                                  <li key={ex.id} className="puc-list-item puc-exercise-row">
                                    <div className="puc-item-head">
                                      <strong className="puc-item-title">{ex.title}</strong>
                                      <div className="puc-assignment-actions">
                                        {delivBadge && (
                                          <span className={`puc-badge tone-${delivBadge.tone}`}>
                                            {delivBadge.label}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="puc-item-meta">
                                      {ex.dueLabel ? (
                                        <span>Para: {ex.dueLabel}</span>
                                      ) : (
                                        <span>{ex.moduleName}</span>
                                      )}
                                      <div className="puc-exercise-actions">
                                        <button
                                          type="button"
                                          className="btn"
                                          disabled={
                                            selectedCourse.aiAllowed === false ||
                                            Boolean(resolvingExerciseIds[ex.id])
                                          }
                                          title={
                                            selectedCourse.aiAllowed === false
                                              ? 'Ative "IA permitida" no topo deste curso para resolver com IA'
                                              : 'Resolver automaticamente com IA e enviar para o GitHub'
                                          }
                                          onClick={() => void handleResolveExerciseDirect(ex)}
                                        >
                                          {resolvingExerciseIds[ex.id] ? 'Enviando...' : 'Resolver'}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn ghost"
                                          title="Visualizar PDF do exercício"
                                          onClick={() => void openInlinePdfPreview(exercisePdfPath, ex.title)}
                                        >
                                          Visualizar
                                        </button>
                                        {hasSolution && (
                                          <button
                                            type="button"
                                            className="btn ghost"
                                            title="Abrir solução formatada em Markdown (.md)"
                                            onClick={() => void openSolutionMarkdownPreview(ex)}
                                          >
                                            Ver solução (.md)
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          className="btn ghost"
                                          disabled={downloadingKey !== null}
                                          title={
                                            hasGeneratedPdf
                                              ? 'Baixar PDF da resolução gerada'
                                              : 'Baixar PDF do enunciado'
                                          }
                                          onClick={() => void triggerDownload(downloadPdfPath, `ex-pdf-${ex.id}`)}
                                        >
                                          {downloadingKey === `ex-pdf-${ex.id}` ? 'Baixando...' : 'Baixar PDF'}
                                        </button>
                                      </div>
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          </details>
                        ))}

                      {filteredAssignments.length === 0 ? (
                        (displayCourseProjects.length === 0 && moduleExercises.length === 0) ||
                        assignmentFilter !== 'all' ? (
                          <div className="puc-state">Nenhum trabalho neste filtro.</div>
                        ) : null
                      ) : (
                        <ul className="puc-list">
                          {filteredAssignments.map((a) => {
                            const badge = statusBadgeInfo(
                              a.deliveryStatus,
                              a.score,
                              a.pointsPossible,
                              a.grade
                            );
                            const delivBadge = a.deliverableStatus
                              ? getDeliverableBadge(a.deliverableStatus)
                              : null;
                            const showAssistantBtn =
                              selectedCourse.aiAllowed !== false || Boolean(a.deliverableStatus);
                            return (
                              <li
                                key={a.id}
                                className={`puc-list-item is-clickable${a.readyToSubmit ? ' puc-ready-to-submit' : ''}`}
                                onClick={() => setOpenAssignment(a)}
                              >
                                <div className="puc-item-head">
                                  <strong className="puc-item-title">{a.name}</strong>
                                  <div className="puc-assignment-actions">
                                    {a.assignmentKind === 'multi_part' && (
                                      <span className="puc-badge tone-accent">
                                        Multi-parte{a.partOrder ? ` · P${a.partOrder}` : ''}
                                      </span>
                                    )}
                                    {a.statementChanged && (
                                      <span className="puc-badge tone-danger">Enunciado mudou</span>
                                    )}
                                    {a.readyToSubmit && (
                                      <span className="puc-badge tone-accent">Pronto para enviar</span>
                                    )}
                                    {delivBadge && (
                                      <span className={`puc-badge tone-${delivBadge.tone}`}>
                                        {delivBadge.label}
                                      </span>
                                    )}
                                    <span className={`puc-badge tone-${badge.tone}`}>{badge.label}</span>
                                  </div>
                                </div>
                                <div className="puc-item-meta">
                                  <span>Prazo: {formatSaoPauloDateTime(a.dueAt)}</span>
                                  {a.submittedAt && (
                                    <span>Entregue: {formatSaoPauloDateTime(a.submittedAt)}</span>
                                  )}
                                  {a.pointsPossible !== null && <span>{formatGradeValue(a.pointsPossible)} pts</span>}
                                  {showAssistantBtn && (
                                    <button
                                      type="button"
                                      className={
                                        a.deliverableStatus === 'enviado_a_verificar' ? 'btn' : 'btn ghost'
                                      }
                                      style={{ marginLeft: 'auto' }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setAssistantTarget({
                                          courseId: a.courseId,
                                          assignmentId: a.id,
                                        });
                                      }}
                                    >
                                      {a.deliverableStatus === 'enviado_a_verificar'
                                        ? 'Abrir para verificar'
                                        : 'Assistente'}
                                    </button>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </>
                  ) : activeTab === 'announcements' ? (
                    announcements.length === 0 ? (
                      <div className="puc-state">Nenhum aviso publicado neste curso.</div>
                    ) : (
                      <ul className="puc-list">
                        {announcements.map((a) => (
                          <li
                            key={a.id}
                            className={`puc-list-item is-clickable${!a.read ? ' is-unread' : ''}`}
                            onClick={() => handleOpenAnnouncement(a)}
                          >
                            <div className="puc-item-head">
                              <strong className="puc-item-title">
                                {!a.read && <span className="puc-unread-dot" aria-label="Não lido" />}
                                {a.title}
                              </strong>
                              <span className="puc-muted">{formatSaoPauloDateTime(a.postedAt)}</span>
                            </div>
                            {a.authorName && <span className="puc-muted">Por {a.authorName}</span>}
                            {a.message && (
                              <p className="puc-announcement-preview">
                                {stripHtml(a.message).slice(0, 220)}
                                {stripHtml(a.message).length > 220 ? '…' : ''}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )
                  ) : activeTab === 'grades' ? (
                    /* Extra #3: Aba Notas */
                    <div className="puc-grades-wrap">
                      <div className="puc-grades-total">
                        <div className="puc-grades-total-row">
                          <div>
                            Total corrigido:{' '}
                            <strong>
                              {courseGradesSummary.earned.toFixed(1)} / {courseGradesSummary.possible.toFixed(1)} pts
                            </strong>
                            {courseGradesSummary.possible > 0 && (() => {
                              const avgPct = Math.round(
                                (courseGradesSummary.earned / courseGradesSummary.possible) * 100
                              );
                              const avgTone = getGradeTone(
                                courseGradesSummary.earned,
                                courseGradesSummary.possible,
                                false
                              );
                              return (
                                <span className={`puc-grade-pill tone-${avgTone}`}>
                                  {' '}
                                  ({avgPct}%)
                                </span>
                              );
                            })()}
                          </div>
                          <div className={`puc-grades-missing${courseGradesSummary.passed ? ' is-passed' : ''}`}>
                            <span>
                              Falta:{' '}
                              <strong>
                                {formatGradePoints(courseGradesSummary.missingForPassing)}/{PUC_PASSING_GRADE}
                              </strong>
                            </span>
                            <span
                              className={`puc-badge ${courseGradesSummary.passed ? 'tone-ok' : 'tone-warm'}`}
                            >
                              {courseGradesSummary.passed ? 'Média atingida' : `Média ${PUC_PASSING_GRADE}`}
                            </span>
                            <button
                              type="button"
                              className={`puc-grades-reset-btn${hasSimulatedGrades ? '' : ' is-hidden'}`}
                              title="Restaurar notas reais"
                              aria-label="Restaurar notas reais"
                              disabled={!hasSimulatedGrades}
                              tabIndex={hasSimulatedGrades ? 0 : -1}
                              onClick={resetGradeSimulation}
                            >
                              <svg
                                viewBox="0 0 24 24"
                                width="14"
                                height="14"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                                <path d="M3 3v5h5" />
                              </svg>
                            </button>
                          </div>
                        </div>
                        <div
                          className="puc-progress-track"
                          role="progressbar"
                          aria-label="Progresso até a média"
                          aria-valuenow={Math.round(courseGradesSummary.progressPct)}
                          aria-valuemin={0}
                          aria-valuemax={100}
                        >
                          <div
                            className={`puc-progress-fill tone-${
                              Object.keys(simulatedScores).length > 0
                                ? 'sim'
                                : getGradeTone(courseGradesSummary.earned, PUC_PASSING_GRADE, false)
                            }`}
                            style={{ width: `${courseGradesSummary.progressPct}%` }}
                          />
                        </div>
                      </div>
                      {courseGradesSummary.rows.length === 0 ? (
                        <div className="puc-state">Nenhuma atividade avaliativa registrada neste curso.</div>
                      ) : (
                        <div className={`puc-grades-table-wrap${courseGradesSummary.rows.length > 8 ? ' is-scrollable' : ''}`}>
                          <table className="puc-grades-table">
                            <colgroup>
                              <col className="puc-grades-col-name" />
                              <col className="puc-grades-col-status" />
                              <col className="puc-grades-col-score" />
                            </colgroup>
                            <thead>
                              <tr>
                                <th>Atividade</th>
                                <th>Status</th>
                                <th>Nota</th>
                              </tr>
                            </thead>
                            <tbody>
                              {courseGradesSummary.rows.map((a) => {
                                const badge = statusBadgeInfo(a.deliveryStatus);
                                const isEditing = editingGradeId === a.id;
                                const isSimulated = typeof simulatedScores[a.id] === 'number';
                                const effectiveScore = isSimulated ? simulatedScores[a.id] : a.score;
                                const gradeTone = getGradeTone(effectiveScore, a.pointsPossible, isSimulated);
                                const displayScore = isSimulated
                                  ? formatGradePoints(simulatedScores[a.id])
                                  : a.score !== null
                                    ? formatGradeValue(a.score)
                                    : a.grade || '—';
                                return (
                                  <tr key={a.id}>
                                    <td className="puc-grade-name-cell" title={a.name}>{a.name}</td>
                                    <td>
                                      <span className={`puc-badge tone-${badge.tone}`}>{badge.label}</span>
                                    </td>
                                    <td
                                      className="puc-grade-cell"
                                      title="Clique para simular esta nota"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (!isEditing) startGradeSimulation(a);
                                      }}
                                    >
                                      {isEditing ? (
                                        <span className="puc-grade-sim-inline">
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            className="puc-grade-sim-input"
                                            autoFocus
                                            value={editingGradeDraft}
                                            onFocus={(e) => e.currentTarget.select()}
                                            onChange={(e) => applyGradeDraft(a, e.target.value)}
                                            onBlur={() => setEditingGradeId(null)}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter' || e.key === 'Escape') {
                                                e.preventDefault();
                                                setEditingGradeId(null);
                                              }
                                            }}
                                          />
                                          {a.pointsPossible !== null ? ` / ${formatGradeValue(a.pointsPossible)}` : ''}
                                        </span>
                                      ) : (
                                        <span className={`puc-grade-pill tone-${gradeTone}`}>
                                          {displayScore}
                                          {a.pointsPossible !== null ? ` / ${formatGradeValue(a.pointsPossible)}` : ''}
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ) : activeTab === 'pages' ? (
                    pages.length === 0 ? (
                      <div className="puc-state">
                        Nenhuma página sincronizada. Use "Sincronização completa" para baixar páginas.
                      </div>
                    ) : (
                      <ul className="puc-list">
                        {pages.map((p) => (
                          <li key={p.slug} className="puc-list-item puc-page-row">
                            <div>
                              <strong className="puc-item-title">{p.title}</strong>
                              <div className="puc-item-meta">
                                <span>Atualizada: {formatSaoPauloDateTime(p.updatedAt)}</span>
                                {p.htmlUrl && (
                                  <a href={p.htmlUrl} target="_blank" rel="noopener noreferrer">
                                    Abrir no Canvas
                                  </a>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="btn ghost"
                              disabled={loadingPageSlug === p.slug}
                              onClick={() => void handleOpenPage(selectedCourse.id, p.slug)}
                            >
                              {loadingPageSlug === p.slug ? 'Abrindo...' : 'Ler offline'}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )
                  ) : (
                    /* Aba Arquivos */
                    <div className="puc-files-wrap">
                      <div className="puc-files-toolbar">
                        <input
                          type="search"
                          className="puc-file-search"
                          placeholder="Buscar arquivo, sprint, categoria ou pasta..."
                          value={fileSearch}
                          onChange={(e) => setFileSearch(e.target.value)}
                        />
                        <div className="puc-file-mode-toggle" role="group" aria-label="Agrupamento de arquivos">
                          <button
                            type="button"
                            className={`puc-file-mode-btn${fileGroupMode === 'category' ? ' is-active' : ''}`}
                            onClick={() => setFileGroupMode('category')}
                          >
                            Por categoria
                          </button>
                          <button
                            type="button"
                            className={`puc-file-mode-btn${fileGroupMode === 'folder' ? ' is-active' : ''}`}
                            onClick={() => setFileGroupMode('folder')}
                          >
                            Por pasta
                          </button>
                        </div>
                      </div>
                      {files.length > 0 && (
                        <div className="puc-file-categories" role="tablist" aria-label="Filtrar arquivos por categoria">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={fileCategoryFilter === 'all'}
                            className={`puc-file-cat-chip${fileCategoryFilter === 'all' ? ' is-active' : ''}`}
                            onClick={() => setFileCategoryFilter('all')}
                          >
                            Todos <span>{files.length}</span>
                          </button>
                          {FILE_CATEGORIES.filter((c) => fileCategoryCounts[c.key] > 0).map((c) => (
                            <button
                              key={c.key}
                              type="button"
                              role="tab"
                              aria-selected={fileCategoryFilter === c.key}
                              className={`puc-file-cat-chip${fileCategoryFilter === c.key ? ' is-active' : ''}`}
                              onClick={() => setFileCategoryFilter(c.key)}
                            >
                              {c.label} <span>{fileCategoryCounts[c.key]}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {groupedFiles.length === 0 ? (
                        <div className="puc-state">
                          {files.length === 0
                            ? 'Nenhum arquivo sincronizado. Use "Sincronização completa" para listar arquivos.'
                            : 'Nenhum arquivo corresponde ao filtro atual.'}
                        </div>
                      ) : (
                        groupedFiles.map((group) => (
                          <details key={group.key} className="puc-folder-group" open>
                            <summary className="puc-folder-summary">
                              <span>{group.title}</span>
                              <span className="puc-muted">{group.items.length}</span>
                            </summary>
                            <ul className="puc-file-list">
                              {group.items.map(({ file: f, ext }) => {
                                const originHint =
                                  f.assignmentName ||
                                  (f.originPath && f.originPath !== 'Raiz' && f.originPath !== group.title
                                    ? f.originPath
                                    : null);
                                return (
                                  <li key={f.id} className="puc-file-row">
                                    <div className="puc-file-info">
                                      <div className="puc-file-name-line">
                                        {ext && <span className="puc-file-ext">{ext.toUpperCase()}</span>}
                                        <span className="puc-file-name">{f.displayName}</span>
                                      </div>
                                      <span className="puc-muted puc-file-meta">
                                        {originHint ? `${originHint} · ` : ''}
                                        {f.size > 0 ? `${formatFileSize(f.size)} · ` : ''}
                                        {formatSaoPauloDateTime(f.updatedAt)}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      className="btn ghost"
                                      disabled={downloadingKey !== null}
                                      onClick={() =>
                                        void triggerDownload(
                                          `/api/puc/files/${f.id}/download`,
                                          `file-${f.id}`
                                        )
                                      }
                                    >
                                      {downloadingKey === `file-${f.id}` ? 'Baixando...' : 'Baixar'}
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </details>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* ---- Modal / Bottom Sheet: Detalhe da Tarefa (Req #3) ---- */}
      {openAssignment && (() => {
        const badge = statusBadgeInfo(
          openAssignment.deliveryStatus,
          openAssignment.score,
          openAssignment.pointsPossible,
          openAssignment.grade
        );
        const safeDescription = sanitizeCanvasHtml(openAssignment.description);
        return (
          <div
            className={`puc-modal-backdrop${isMobile ? ' is-sheet' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-label={openAssignment.name}
            onClick={() => setOpenAssignment(null)}
          >
            <div className="puc-modal puc-detail-modal" onClick={(e) => e.stopPropagation()}>
              <div className="puc-modal-header">
                <div>
                  {openAssignment.courseName && (
                    <span className="puc-course-chip">{openAssignment.courseName}</span>
                  )}
                  <h3>{openAssignment.name}</h3>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className={`btn ghost${submitPanelOpen ? ' is-active-btn' : ''}`}
                    onClick={() => {
                      setSubmitPanelOpen((v) => !v);
                      setSubmitError('');
                      setSubmitSuccess('');
                    }}
                  >
                    {submitPanelOpen ? 'Cancelar envio' : 'Enviar anexo'}
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => {
                      const target = { courseId: openAssignment.courseId, assignmentId: openAssignment.id };
                      setOpenAssignment(null);
                      setSubmitPanelOpen(false);
                      setAssistantTarget(target);
                    }}
                  >
                    Assistente
                  </button>
                  {openAssignment.htmlUrl && (
                    <a
                      href={openAssignment.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn ghost"
                    >
                      Abrir no Canvas
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setOpenAssignment(null);
                      setSubmitPanelOpen(false);
                    }}
                  >
                    Fechar
                  </button>
                </div>
              </div>
              <div className="puc-modal-body">
                {submitPanelOpen && (
                  <form
                    className="puc-ai-box"
                    style={{ marginBottom: 14 }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (submitFiles.length === 0) {
                        setSubmitError('Selecione pelo menos um arquivo para enviar.');
                        return;
                      }
                      const fileListLabel = submitFiles.map((f) => f.name).join(', ');
                      if (
                        !window.confirm(
                          `Confirmar envio para o Canvas?\n\nTrabalho: ${openAssignment.name}\nArquivos: ${fileListLabel}`
                        )
                      ) {
                        return;
                      }
                      setSubmittingCanvas(true);
                      setSubmitError('');
                      setSubmitSuccess('');
                      try {
                        const encodedFiles = await Promise.all(
                          submitFiles.map(
                            (file) =>
                              new Promise<{ name: string; mimeType: string; contentBase64: string }>(
                                (resolve, reject) => {
                                  const reader = new FileReader();
                                  reader.onload = () => {
                                    const res = String(reader.result || '');
                                    const b64 = res.includes(',') ? res.split(',')[1] : res;
                                    resolve({
                                      name: file.name,
                                      mimeType: file.type || 'application/octet-stream',
                                      contentBase64: b64,
                                    });
                                  };
                                  reader.onerror = () => reject(new Error(`Falha ao ler ${file.name}`));
                                  reader.readAsDataURL(file);
                                }
                              )
                          )
                        );
                        const resp = await api<{
                          ok: boolean;
                          submittedAt: string;
                          workflowState: string;
                          attachments?: AssignmentAttachment[];
                          convertedToPdf?: boolean;
                          conversionNote?: string;
                        }>(`/puc/${openAssignment.courseId}/assignments/${openAssignment.id}/submit`, {
                          method: 'POST',
                          body: JSON.stringify({
                            confirmSubmit: true,
                            comment: submitComment.trim() || undefined,
                            files: encodedFiles,
                          }),
                        });
                        setSubmitSuccess(
                          resp.conversionNote
                            ? `Anexo enviado para o Canvas com sucesso! ${resp.conversionNote}`
                            : 'Anexo enviado para o Canvas com sucesso!'
                        );
                        setSubmitFiles([]);
                        setSubmitComment('');
                        setOpenAssignment((prev) =>
                          prev
                            ? {
                                ...prev,
                                workflowState: resp.workflowState || 'submitted',
                                submittedAt: resp.submittedAt || new Date().toISOString(),
                                deliveryStatus: 'entregue',
                                attachments: resp.attachments?.length ? resp.attachments : prev.attachments,
                              }
                            : prev
                        );
                        void loadBaseData();
                      } catch (err) {
                        let msg = err instanceof Error ? err.message : 'Erro ao enviar anexo para o Canvas.';
                        try {
                          const parsed = JSON.parse(msg);
                          if (parsed && typeof parsed.error === 'string') msg = parsed.error;
                        } catch {
                          // mantém mensagem original
                        }
                        setSubmitError(msg);
                      } finally {
                        setSubmittingCanvas(false);
                      }
                    }}
                  >
                    <div className="puc-ai-head">
                      <strong>Enviar anexo para o Canvas (somente você)</strong>
                    </div>
                    <p className="puc-muted" style={{ margin: '4px 0 10px' }}>
                      Envio manual direto para a PUC Minas. Máximo 5 arquivos (25 MB no total).
                      {openAssignment.allowedExtensions && openAssignment.allowedExtensions.length > 0 && (
                        <>
                          {' '}
                          Extensões aceitas:{' '}
                          <strong>
                            {openAssignment.allowedExtensions.map((ext) => `.${ext}`).join(', ')}
                          </strong>
                          {openAssignment.allowedExtensions.includes('pdf') &&
                            !openAssignment.allowedExtensions.includes('jpg') &&
                            !openAssignment.allowedExtensions.includes('jpeg') && (
                              <> (imagens JPG/PNG são convertidas automaticamente para PDF)</>
                            )}
                          .
                        </>
                      )}
                    </p>
                    <input
                      type="file"
                      multiple
                      disabled={submittingCanvas}
                      onChange={(e) => {
                        const list = e.target.files ? Array.from(e.target.files) : [];
                        setSubmitFiles(list);
                        setSubmitError('');
                      }}
                    />
                    {submitFiles.length > 0 && (
                      <ul className="puc-detail-sublist" style={{ marginTop: 8 }}>
                        {submitFiles.map((f, idx) => (
                          <li key={`${f.name}-${idx}`}>
                            {f.name} ({formatFileSize(f.size)})
                          </li>
                        ))}
                      </ul>
                    )}
                    <input
                      type="text"
                      placeholder="Comentário opcional para o professor..."
                      value={submitComment}
                      disabled={submittingCanvas}
                      onChange={(e) => setSubmitComment(e.target.value)}
                      style={{ marginTop: 8, width: '100%' }}
                    />
                    <div className="row" style={{ marginTop: 10 }}>
                      <button
                        type="submit"
                        className="btn"
                        disabled={submittingCanvas || submitFiles.length === 0}
                      >
                        {submittingCanvas ? 'Enviando para o Canvas...' : 'Confirmar e enviar para o Canvas'}
                      </button>
                    </div>
                    {submitError && (
                      <p className="puc-feedback is-error" role="alert">
                        {submitError}
                      </p>
                    )}
                    {submitSuccess && <p className="puc-feedback is-ok">{submitSuccess}</p>}
                  </form>
                )}
                <div className="puc-detail-meta-grid">
                  <div>
                    <span className="puc-muted">Status</span>
                    <div>
                      <span className={`puc-badge tone-${badge.tone}`}>{badge.label}</span>
                    </div>
                  </div>
                  <div>
                    <span className="puc-muted">Prazo (Brasília)</span>
                    <strong>{formatSaoPauloDateTime(openAssignment.dueAt)}</strong>
                  </div>
                  <div>
                    <span className="puc-muted">Entregue em</span>
                    <strong>{formatSaoPauloDateTime(openAssignment.submittedAt)}</strong>
                  </div>
                  <div>
                    <span className="puc-muted">Nota / Pontos</span>
                    <strong>
                      {openAssignment.score !== null ? formatGradeValue(openAssignment.score) : openAssignment.grade || '—'}
                      {openAssignment.pointsPossible !== null ? ` / ${formatGradeValue(openAssignment.pointsPossible)}` : ''}
                    </strong>
                  </div>
                  {openAssignment.submissionTypes.length > 0 && (
                    <div>
                      <span className="puc-muted">Tipo de entrega</span>
                      <strong>{openAssignment.submissionTypes.join(', ')}</strong>
                    </div>
                  )}
                </div>

                {openAssignment.attachments && openAssignment.attachments.length > 0 && (
                  <div className="puc-detail-section">
                    <h4>Anexos enviados</h4>
                    <ul className="puc-detail-sublist">
                      {openAssignment.attachments.map((att, idx) => (
                        <li key={`${att.display_name}-${idx}`}>
                          {att.display_name} ({formatFileSize(att.size)})
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {openAssignment.rubric && openAssignment.rubric.length > 0 && (
                  <div className="puc-detail-section">
                    <h4>Rubrica</h4>
                    <ul className="puc-detail-sublist">
                      {openAssignment.rubric.map((crit, idx) => (
                        <li key={crit.id || idx}>
                          <strong>{crit.description}</strong> ({crit.points} pts)
                          {crit.long_description ? ` — ${crit.long_description}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="puc-detail-section">
                  <h4>Descrição</h4>
                  {safeDescription ? (
                    <div
                      className="puc-rich-html"
                      dangerouslySetInnerHTML={{ __html: safeDescription }}
                    />
                  ) : (
                    <p className="puc-muted">Sem descrição cadastrada no Canvas.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ---- Modal / Bottom Sheet: Detalhe do Aviso (Req #3) ---- */}
      {openAnnouncement && (
        <div
          className={`puc-modal-backdrop${isMobile ? ' is-sheet' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={openAnnouncement.title}
          onClick={() => setOpenAnnouncement(null)}
        >
          <div className="puc-modal puc-detail-modal" onClick={(e) => e.stopPropagation()}>
            <div className="puc-modal-header">
              <div>
                {openAnnouncement.courseName && (
                  <span className="puc-course-chip">{openAnnouncement.courseName}</span>
                )}
                <h3>{openAnnouncement.title}</h3>
                <span className="puc-muted">
                  {openAnnouncement.authorName ? `Por ${openAnnouncement.authorName} · ` : ''}
                  {formatSaoPauloDateTime(openAnnouncement.postedAt)}
                </span>
              </div>
              <div className="row">
                {openAnnouncement.htmlUrl && (
                  <a
                    href={openAnnouncement.htmlUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn ghost"
                  >
                    Abrir no Canvas
                  </a>
                )}
                <button type="button" className="btn" onClick={() => setOpenAnnouncement(null)}>
                  Fechar
                </button>
              </div>
            </div>
            <div className="puc-modal-body">
              <div
                className="puc-rich-html"
                dangerouslySetInnerHTML={{ __html: sanitizeCanvasHtml(openAnnouncement.message) }}
              />
            </div>
          </div>
        </div>
      )}

      {/* ---- Modal de leitura offline de Página HTML ---- */}
      {openPage && (
        <div
          className="puc-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={openPage.title}
          onClick={() => setOpenPage(null)}
        >
          <div className="puc-modal" onClick={(e) => e.stopPropagation()}>
            <div className="puc-modal-header">
              <h3>{openPage.title}</h3>
              <div className="row">
                {openPage.htmlUrl && (
                  <a
                    href={openPage.htmlUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn ghost"
                  >
                    Abrir no Canvas
                  </a>
                )}
                <button type="button" className="btn" onClick={() => setOpenPage(null)}>
                  Fechar
                </button>
              </div>
            </div>
            <iframe
              className="puc-page-iframe"
              title={openPage.title}
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              srcDoc={buildOfflineSrcDoc(openPage.title, openPage.body)}
            />
          </div>
        </div>
      )}
      {pdfPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="puc-preview-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={`Pré-visualização: ${pdfPreview.title}`}
            onClick={() => setPdfPreview(null)}
          >
            <div className="puc-preview-dialog" onClick={(e) => e.stopPropagation()}>
              <div className="puc-modal-header">
                <div>
                  <span className="puc-muted">Pré-visualização do exercício</span>
                  <h3>{pdfPreview.title}</h3>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={downloadingKey !== null}
                    onClick={() =>
                      void triggerDownload(pdfPreview.downloadPath, `preview-dl-${pdfPreview.title}`)
                    }
                  >
                    Baixar PDF
                  </button>
                  <button type="button" className="btn" onClick={() => setPdfPreview(null)}>
                    Fechar
                  </button>
                </div>
              </div>
              <div className="puc-preview-body">
                {pdfPreview.loading ? (
                  <div className="puc-state">Carregando pré-visualização...</div>
                ) : pdfPreview.error ? (
                  <div className="puc-feedback is-error" role="alert">
                    {pdfPreview.error}
                  </div>
                ) : pdfPreview.url ? (
                  <iframe
                    title={pdfPreview.title}
                    src={pdfPreview.url}
                    className="puc-file-preview-iframe"
                  />
                ) : null}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* ---- Modal de pré-visualização da solução em Markdown (.md formatado) ---- */}
      {solutionPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="puc-preview-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={`Solução em Markdown: ${solutionPreview.title}`}
            onClick={() => setSolutionPreview(null)}
          >
            <div className="puc-preview-dialog" onClick={(e) => e.stopPropagation()}>
              <div className="puc-modal-header">
                <div>
                  <span className="puc-muted">Solução formatada (.md)</span>
                  <h3>{solutionPreview.title}</h3>
                </div>
                <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  {solutionPreview.markdown && (
                    <>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => {
                          if (typeof navigator !== 'undefined' && navigator.clipboard) {
                            void navigator.clipboard.writeText(solutionPreview.markdown).then(() => {
                              setSolutionPreview((prev) => (prev ? { ...prev, copied: true } : prev));
                              window.setTimeout(() => {
                                setSolutionPreview((prev) => (prev ? { ...prev, copied: false } : prev));
                              }, 2000);
                            });
                          }
                        }}
                      >
                        {solutionPreview.copied ? 'Copiado!' : 'Copiar .md'}
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={downloadingKey !== null}
                        onClick={() =>
                          void triggerDownload(
                            `/api/puc/assistant/deliverables/${solutionPreview.courseId}/${solutionPreview.assignmentId}/export.md`,
                            `ex-md-${solutionPreview.assignmentId}`
                          )
                        }
                      >
                        Baixar .md
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => {
                      const target = {
                        courseId: solutionPreview.courseId,
                        assignmentId: solutionPreview.assignmentId,
                      };
                      setSolutionPreview(null);
                      setAssistantTarget(target);
                    }}
                  >
                    Abrir no Assistente
                  </button>
                  <button type="button" className="btn" onClick={() => setSolutionPreview(null)}>
                    Fechar
                  </button>
                </div>
              </div>
              <div className="puc-preview-body" style={{ overflowY: 'auto', padding: '16px 20px' }}>
                {solutionPreview.loading ? (
                  <div className="puc-state">Carregando solução...</div>
                ) : solutionPreview.error ? (
                  <div className="puc-feedback is-error" role="alert">
                    {solutionPreview.error}
                  </div>
                ) : (
                  <div
                    className="puc-markdown-preview puc-rich-html"
                    dangerouslySetInnerHTML={{
                      __html: renderMarkdownToHtml(solutionPreview.markdown),
                    }}
                  />
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* ---- Modal do Assistente de Trabalhos PUC ---- */}
      {assistantTarget && (
        <PucWorkAssistantModal
          courseId={assistantTarget.courseId}
          assignmentId={assistantTarget.assignmentId}
          isMobile={isMobile}
          onClose={() => setAssistantTarget(null)}
          onSwitchAssignment={(cid, aid) => setAssistantTarget({ courseId: cid, assignmentId: aid })}
          onTriggerDownload={triggerDownload}
          onUpdated={() => {
            void loadBaseData();
            if (selectedCourseId && (activeTab === 'assignments' || activeTab === 'grades')) {
              api<PucAssignment[]>(`/puc/${selectedCourseId}/assignments`)
                .then(setAssignments)
                .catch(() => undefined);
              api<MultiPartProjectSummary[]>(`/puc/assistant/projects?courseId=${selectedCourseId}`)
                .then(setCourseProjects)
                .catch(() => undefined);
              api<PucModuleExercise[]>(`/puc/${selectedCourseId}/module-exercises`)
                .then(setModuleExercises)
                .catch(() => undefined);
            }
          }}
        />
      )}
    </div>
  );
}
