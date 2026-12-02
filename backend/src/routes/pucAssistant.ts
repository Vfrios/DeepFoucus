import crypto from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import { getCanvasToken, markCanvasToken401 } from '../lib/canvasAuth';
import { getDb } from '../lib/mongo';
import {
  AiProviderId,
  ConcreteProviderId,
  downloadAndExtractCanvasAttachment,
  generateDeliverable,
  listConfiguredProviders,
  PdfVisionPage,
  reviewDeliverable,
} from '../lib/pucAssistantAi';
import {
  AssignmentKind,
  AssignmentRecord,
  buildDeliverableContext,
  buildUnderstandingSummary,
  canExportDeliverable,
  canGenerateForPart,
  canPublishDeliverable,
  canValidateDeliverable,
  checkAnswerCompleteness,
  classifyAssignmentsForCourse,
  CompletenessCheckResult,
  computePartTimelineState,
  CourseLessonSummary,
  DELIVERABLE_STATUS_LABEL,
  DeliverableStatus,
  extractCanvasFileRefsFromHtml,
  extractCodeFilesFromMarkdown,
  ExtractedAttachmentText,
  findPendingPlaceholders,
  formatHandwrittenCopyTxt,
  isReadyToSubmitInCanvas,
  MultiPartProjectSpec,
  normalizeDeliverableStatus,
  PART_TIMELINE_LABEL,
  PreviousPartApprovedInput,
  PreviousSubmissionInput,
  sanitizeHtmlToText,
  transitionStatusOnEdit,
} from '../lib/pucAssistantCore';
import { classifyDeliveryStatus } from '../lib/canvasUtils';
import {
  generateDeliverableCodeZipBuffer,
  generateDeliverablePdfBuffer,
  generateHandwrittenPrintHtml,
} from '../lib/pucAssistantPdf';
import {
  buildDeliverableGithubPaths,
  fetchGithubPublishedFile,
  getGithubConfigStatus,
  getGithubTokenAndConfig,
  GithubApiError,
  GithubFileToCommit,
  markGithubAuthError,
  publishDeliverableToGithub,
  resolveCourseAcronym,
  saveGithubConfig,
  sha256Text,
  testGithubConnection,
} from '../lib/pucGithub';
import { extractPublicGithubUrls, fetchPublicGithubContexts } from '../lib/pucPublicRepo';
import { sanitizeSegment, verifyDownloadToken } from './pucDownload';
import type { Db } from 'mongodb';

// Rate limit em memória para geração/revisão com IA (10 req / 5 min por usuário/IP)
const AI_GEN_WINDOW_MS = 5 * 60_000;
const AI_GEN_MAX_REQUESTS = 10;
const aiGenHits = new Map<string, number[]>();

function checkAiGenRateLimit(key: string): boolean {
  const now = Date.now();
  const prev = (aiGenHits.get(key) || []).filter((ts) => now - ts < AI_GEN_WINDOW_MS);
  if (prev.length >= AI_GEN_MAX_REQUESTS) {
    aiGenHits.set(key, prev);
    return false;
  }
  prev.push(now);
  aiGenHits.set(key, prev);
  if (aiGenHits.size > 200) {
    for (const [k, v] of aiGenHits.entries()) {
      if (v.every((ts) => now - ts >= AI_GEN_WINDOW_MS)) aiGenHits.delete(k);
    }
  }
  return true;
}

// Rate limit para rotas GitHub (15 req / 5 min por usuário/IP)
const GITHUB_MAX_REQUESTS = 15;
const githubHits = new Map<string, number[]>();

function checkGithubRateLimit(key: string): boolean {
  const now = Date.now();
  const prev = (githubHits.get(key) || []).filter((ts) => now - ts < AI_GEN_WINDOW_MS);
  if (prev.length >= GITHUB_MAX_REQUESTS) {
    githubHits.set(key, prev);
    return false;
  }
  prev.push(now);
  githubHits.set(key, prev);
  if (githubHits.size > 200) {
    for (const [k, v] of githubHits.entries()) {
      if (v.every((ts) => now - ts >= AI_GEN_WINDOW_MS)) githubHits.delete(k);
    }
  }
  return true;
}

async function tryFetchFromGithubIfUnchanged(
  db: Db,
  deliverable: any,
  kind: 'pdf' | 'md' | 'zip' | 'txt'
): Promise<Buffer | null> {
  const currentMarkdown = String(deliverable?.current_markdown || '');
  const currentHash = sha256Text(currentMarkdown);
  const publications = Array.isArray(deliverable?.publications) ? deliverable.publications : [];
  const latestPub = publications[publications.length - 1];
  if (!latestPub || latestPub.contentHash !== currentHash) return null;

  const targetPath =
    kind === 'pdf'
      ? latestPub.pdfPath
      : kind === 'md'
        ? latestPub.mdPath
        : kind === 'txt'
          ? latestPub.txtPath
          : latestPub.zipPath;
  if (!targetPath) return null;

  const gh = await getGithubTokenAndConfig(db);
  if (!gh.token || !gh.doc) return null;

  try {
    return await fetchGithubPublishedFile(
      {
        token: gh.token,
        owner: gh.doc.owner,
        repo: gh.doc.repo,
        branch: gh.doc.branch || 'main',
        path: targetPath,
      },
      {
        onAuthError: (st) => markGithubAuthError(db, st),
      }
    );
  } catch {
    return null;
  }
}

/**
 * Coleta e lê os anexos DO ENUNCIADO do trabalho atual:
 * 1) Links de arquivos do Canvas embutidos no HTML da descrição (`assignment.description`).
 * 2) Não mistura com anexos de outros trabalhos!
 */
async function collectStatementAttachments(
  assignment: any,
  canvasToken: string | null,
  onUnauthorized: () => Promise<void>,
  opts: { includeVision?: boolean } = {}
): Promise<{ attachments: ExtractedAttachmentText[]; visionPages: PdfVisionPage[] }> {
  const attachments: ExtractedAttachmentText[] = [];
  const visionPages: PdfVisionPage[] = [];
  if (!canvasToken) return { attachments, visionPages };

  const htmlRefs = extractCanvasFileRefsFromHtml(assignment?.description);
  const seenIds = new Set<number>();
  const targets: Array<{ fileId: number; name: string; contentType: string }> = [];

  for (const ref of htmlRefs) {
    if (seenIds.has(ref.fileId)) continue;
    seenIds.add(ref.fileId);
    targets.push({
      fileId: ref.fileId,
      name: ref.label,
      contentType: ref.label.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream',
    });
  }

  for (const t of targets.slice(0, 4)) {
    const res = await downloadAndExtractCanvasAttachment(
      t.fileId,
      t.name,
      t.contentType,
      canvasToken,
      onUnauthorized,
      { includeVision: Boolean(opts.includeVision) }
    );
    attachments.push(res.attachment);
    if (res.visionPages.length > 0) {
      visionPages.push(...res.visionPages);
    }
  }

  return { attachments, visionPages };
}

async function executeGithubPublish(db: Db, cid: number, aid: number) {
  const [deliverable, assignment, course, tokenDoc, gh] = await Promise.all([
    db.collection('puc_deliverables').findOne({ course_id: cid, assignment_id: aid }),
    db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
    db.collection('canvas_courses').findOne({ canvas_id: cid }),
    db.collection('canvas_auth').findOne({ _id: 'puc' as any }),
    getGithubTokenAndConfig(db),
  ]);

  if (!deliverable) {
    throw Object.assign(new Error('Entrega não encontrada.'), { httpStatus: 404 });
  }
  if (!gh.doc || !gh.token) {
    throw Object.assign(
      new Error('GitHub privado não configurado. Configure o token e repositório na aba GitHub da página PUC.'),
      { httpStatus: 400 }
    );
  }

  const markdown = String(deliverable.current_markdown || '');
  const expectedNums: number[] = Array.isArray(deliverable.expected_question_numbers)
    ? deliverable.expected_question_numbers
    : [];
  const rawCompleteness = checkAnswerCompleteness(expectedNums, markdown);
  const effectiveCompleteness = deliverable.completeness_overridden
    ? { ...rawCompleteness, passed: true }
    : rawCompleteness;
  const gate = canPublishDeliverable(deliverable.status, markdown, effectiveCompleteness);
  if (!gate.allowed) {
    throw Object.assign(
      new Error(gate.reasons[0] || 'Entrega bloqueada para publicação no GitHub.'),
      { httpStatus: 400, reasons: gate.reasons, pendingPlaceholders: gate.pendingPlaceholders }
    );
  }

  const courseName = String(course?.name || assignment?.course_name || deliverable.course_name || `Curso ${cid}`);
  const assignmentName = String(assignment?.name || deliverable.assignment_name || `Trabalho ${aid}`);
  const studentName = String(deliverable.student_name || tokenDoc?.canvas_user_name || 'Aluno PUC Minas');
  const isGroup = Boolean(deliverable.is_group);
  const isHandwritten = Boolean(deliverable.is_handwritten);
  const groupMembers = isGroup
    ? Array.isArray(deliverable.group_members) && deliverable.group_members.length > 0
      ? deliverable.group_members
      : Array.isArray(course?.group_members)
        ? course.group_members
        : []
    : [];

  const nextVersion = Number(deliverable.last_published_version || 0) + 1;
  const codeFiles = extractCodeFilesFromMarkdown(markdown);
  const paths = buildDeliverableGithubPaths({
    semester: String(course?.term_name || 'sem-semestre'),
    courseAcronym: resolveCourseAcronym({
      aliases: course?.aliases,
      auto_aliases: course?.auto_aliases,
      course_code: course?.course_code,
      name: courseName,
    }),
    assignmentName,
    version: nextVersion,
    isHandwritten,
    codeFiles,
  });

  // Monta SOMENTE os arquivos da entrega (nunca anexos/materiais/dados do Canvas)
  const filesToCommit: GithubFileToCommit[] = [
    { path: paths.mdPath, content: Buffer.from(markdown, 'utf8') },
  ];

  if (isHandwritten && paths.txtPath) {
    const txtContent = formatHandwrittenCopyTxt(markdown, { courseName, assignmentName });
    filesToCommit.push({ path: paths.txtPath, content: Buffer.from(txtContent, 'utf8') });
  } else if (paths.pdfPath) {
    const pdfBuffer = await generateDeliverablePdfBuffer({
      courseName,
      assignmentName,
      studentName,
      groupMembers,
      markdown,
    });
    filesToCommit.push({ path: paths.pdfPath, content: pdfBuffer });
  }

  if (paths.codeFilePaths.length > 0 && paths.zipPath) {
    for (const cf of paths.codeFilePaths) {
      filesToCommit.push({ path: cf.path, content: Buffer.from(cf.content, 'utf8') });
    }
    const zipBuffer = await generateDeliverableCodeZipBuffer({
      assignmentName,
      markdown,
      explicitFiles: codeFiles,
    });
    filesToCommit.push({ path: paths.zipPath, content: zipBuffer });
  }

  // Se a entrega veio do agente em `pendentes/`, remove atomicamente esses arquivos no mesmo commit!
  const pendingPathsToDelete: string[] = Array.isArray(deliverable.pending_github_paths)
    ? deliverable.pending_github_paths.filter((p: unknown): p is string => typeof p === 'string' && p.startsWith('pendentes/'))
    : [];

  // Publicação atômica no GitHub privado (se falhar, status permanece 'validada' no Mongo!)
  const published = await publishDeliverableToGithub(
    {
      token: gh.token,
      owner: gh.doc.owner,
      repo: gh.doc.repo,
      branch: gh.doc.branch || 'main',
      folderPath: paths.folderPath,
      commitMessage: paths.commitMessage,
      files: filesToCommit,
      ...(pendingPathsToDelete.length > 0 ? { deletePaths: pendingPathsToDelete } : {}),
    },
    {
      onAuthError: (st) => markGithubAuthError(db, st),
    }
  );

  const now = new Date();
  const contentHash = sha256Text(markdown);
  const pubRecord = {
    version: nextVersion,
    commitSha: published.commitSha,
    htmlUrl: published.htmlUrl,
    folderUrl: published.folderUrl,
    pdfPath: paths.pdfPath,
    txtPath: paths.txtPath,
    mdPath: paths.mdPath,
    zipPath: paths.zipPath,
    codePaths: paths.codeFilePaths.map((c) => c.path),
    movedFromPending: pendingPathsToDelete.length > 0,
    publishedAt: now.toISOString(),
    contentHash,
  };

  const prevPubs = Array.isArray(deliverable.publications) ? deliverable.publications : [];
  const updatedPubs = [...prevPubs, pubRecord].slice(-50);

  // Só muda status para 'entrega_gerada' APÓS confirmação do commit pela API do GitHub!
  // Limpeza do Mongo: mantém só texto atual, status e metadados; versões antigas ficam apenas no GitHub!
  await Promise.all([
    db.collection('puc_deliverables').updateOne(
      { course_id: cid, assignment_id: aid },
      {
        $set: {
          status: 'entrega_gerada' as DeliverableStatus,
          content_hash: contentHash,
          last_published_version: nextVersion,
          last_published_hash: contentHash,
          last_published_sha: published.commitSha,
          last_published_url: published.htmlUrl,
          last_published_folder_url: published.folderUrl,
          last_published_at: now,
          publications: updatedPubs,
          pending_github_paths: [],
          pending_github_folder: null,
          pending_commit_sha: null,
          pending_html_url: null,
          pending_folder_url: null,
          statement_changed: false,
          versions: [],
          updated_at: now,
        },
      }
    ),
    db.collection('puc_agent_records').updateOne(
      { course_id: cid, assignment_id: aid },
      {
        $set: {
          status: 'no_github',
          decision_reason: `Verificado e movido para pasta definitiva no GitHub (v${nextVersion})`,
          pending_github_paths: [],
          pending_html_url: null,
          pending_folder_url: null,
          final_commit_sha: published.commitSha,
          final_html_url: published.htmlUrl,
          final_folder_url: published.folderUrl,
          final_version: nextVersion,
          statement_changed: false,
          updated_at: now,
        },
      }
    ),
  ]);

  return {
    status: 'entrega_gerada' as DeliverableStatus,
    statusLabel: DELIVERABLE_STATUS_LABEL.entrega_gerada,
    publication: pubRecord,
    publications: updatedPubs,
    retriesUsed: published.retriesUsed,
  };
}

function parseNumericId(raw: string): number | null {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseProvider(raw: unknown): AiProviderId {
  if (raw === 'gemini' || raw === 'groq' || raw === 'openrouter' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

function parseEditableStatus(raw: unknown): DeliverableStatus | null {
  if (raw === 'rascunho' || raw === 'revisada_por_mim' || raw === 'validada') {
    return raw;
  }
  if (raw === 'pronta') return 'validada';
  return null;
}

function cleanGroupMembers(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 80);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out.slice(0, 15);
}

// ---- Jobs de geração em segundo plano do Modo Assistente ----

export type AssistantGenerationJobStatus = 'running' | 'completed' | 'failed';

export interface AssistantGenerationJobResult {
  status: DeliverableStatus;
  statusLabel: string;
  provider: string;
  providerLabel: string;
  model: string;
  visionPagesUsed: number;
  completeness: CompletenessCheckResult;
  validationWarnings: string[];
}

export interface AssistantGenerationJobSummary {
  jobId: string;
  courseId: number;
  assignmentId: number;
  courseName: string;
  assignmentName: string;
  status: AssistantGenerationJobStatus;
  stage: string;
  error: string | null;
  result: AssistantGenerationJobResult | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string | null;
}

const ASSISTANT_JOB_STALE_MS = 10 * 60_000;
const activeAssistantJobs = new Map<string, string>();

function assistantJobKey(cid: number, aid: number): string {
  return `${cid}:${aid}`;
}

function serializeAssistantJob(doc: any): AssistantGenerationJobSummary {
  return {
    jobId: String(doc.job_id),
    courseId: Number(doc.course_id),
    assignmentId: Number(doc.assignment_id),
    courseName: String(doc.course_name || ''),
    assignmentName: String(doc.assignment_name || ''),
    status: (doc.status as AssistantGenerationJobStatus) || 'running',
    stage: String(doc.stage || ''),
    error: typeof doc.error === 'string' ? doc.error : null,
    result: doc.result ?? null,
    startedAt: doc.started_at ? new Date(doc.started_at).toISOString() : null,
    finishedAt: doc.finished_at ? new Date(doc.finished_at).toISOString() : null,
    updatedAt: doc.updated_at ? new Date(doc.updated_at).toISOString() : null,
  };
}

async function reconcileAssistantJob(db: Db, doc: any): Promise<any | null> {
  if (!doc) return null;
  if (doc.status !== 'running') return doc;

  const key = assistantJobKey(Number(doc.course_id), Number(doc.assignment_id));
  const inMemoryJobId = activeAssistantJobs.get(key);
  const startedMs = doc.started_at ? new Date(doc.started_at).getTime() : 0;
  const isStale = startedMs > 0 && Date.now() - startedMs > ASSISTANT_JOB_STALE_MS;

  if (inMemoryJobId !== doc.job_id || isStale) {
    const now = new Date();
    const errorMsg =
      'A geração em segundo plano foi interrompida antes de concluir. Você pode gerar novamente.';
    await db.collection('puc_assistant_jobs').updateOne(
      { job_id: doc.job_id, status: 'running' },
      {
        $set: {
          status: 'failed',
          stage: 'Interrompido',
          error: errorMsg,
          finished_at: now,
          updated_at: now,
        },
      }
    );
    return {
      ...doc,
      status: 'failed',
      stage: 'Interrompido',
      error: errorMsg,
      finished_at: now,
      updated_at: now,
    };
  }

  return doc;
}

async function getLatestAssistantJob(db: Db, cid: number, aid: number): Promise<any | null> {
  const doc = await db
    .collection('puc_assistant_jobs')
    .findOne({ course_id: cid, assignment_id: aid }, { sort: { created_at: -1 } });
  return reconcileAssistantJob(db, doc);
}

async function getActiveAssistantJobs(db: Db): Promise<any[]> {
  const docs = await db
    .collection('puc_assistant_jobs')
    .find({ status: 'running' })
    .sort({ started_at: -1 })
    .limit(20)
    .toArray();
  const reconciled = await Promise.all(docs.map((d) => reconcileAssistantJob(db, d)));
  return reconciled.filter((d): d is any => Boolean(d && d.status === 'running'));
}

interface RunAssistantGenerationParams {
  db: Db;
  jobId: string;
  cid: number;
  aid: number;
  course: any;
  assignment: any;
  lessons: any;
  tokenAuth: Awaited<ReturnType<typeof getCanvasToken>>;
  existingDeliverable: any;
  previousPartApproved: PreviousPartApprovedInput | null;
  confirmedDivergence: boolean;
  manualStatement: string;
  preferredProvider: AiProviderId;
  textSize: 'grande' | 'medio' | 'pequeno' | 'curto';
  customInstructions: string;
  requestedGroupMembers?: unknown;
  requestedStudentName?: string;
}

async function updateAssistantJobStage(db: Db, jobId: string, stage: string): Promise<void> {
  await db
    .collection('puc_assistant_jobs')
    .updateOne({ job_id: jobId }, { $set: { stage, updated_at: new Date() } })
    .catch(() => undefined);
}

async function runAssistantGenerationJob(params: RunAssistantGenerationParams): Promise<void> {
  const {
    db,
    jobId,
    cid,
    aid,
    course,
    assignment,
    lessons,
    tokenAuth,
    existingDeliverable,
    previousPartApproved,
    confirmedDivergence,
    manualStatement,
    preferredProvider,
    textSize,
    customInstructions,
    requestedGroupMembers,
    requestedStudentName,
  } = params;
  const key = assistantJobKey(cid, aid);

  try {
    await updateAssistantJobStage(db, jobId, 'Coletando materiais do curso e anexos do enunciado...');

    const [coursePages, courseFiles, otherAssignments] = await Promise.all([
      db.collection('canvas_pages').find({ course_id: cid }).limit(40).toArray(),
      db.collection('canvas_files').find({ course_id: cid }).limit(60).toArray(),
      db
        .collection('canvas_assignments')
        .find({
          course_id: cid,
          canvas_id: { $ne: aid },
          $or: [{ workflow_state: 'graded' }, { submitted_at: { $ne: null } }],
        })
        .sort({ submitted_at: -1, due_at: -1 })
        .limit(5)
        .toArray(),
    ]);

    const onUnauthorized = async () => {
      await markCanvasToken401(db);
    };

    const { attachments: assignmentAttachments, visionPages } = await collectStatementAttachments(
      assignment,
      tokenAuth.token,
      onUnauthorized,
      { includeVision: true }
    );

    const understanding = buildUnderstandingSummary({
      courseId: cid,
      courseName: String(course?.name || assignment.course_name || `Curso ${cid}`),
      assignment: assignment as unknown as AssignmentRecord,
      attachments: assignmentAttachments,
      manualStatement: manualStatement || null,
      myProject: typeof course?.my_project === 'string' ? course.my_project : null,
    });

    if (!understanding.canProceed && visionPages.length === 0) {
      throw new Error(
        understanding.blockReason ||
          'Anexo ilegível ou vazio. Cole o enunciado manualmente antes de gerar.'
      );
    }

    if (understanding.titleDivergence.hasDivergence && !confirmedDivergence) {
      throw new Error(
        understanding.titleDivergence.reason ||
          'Divergência detectada entre o título do trabalho e o anexo. Confirme para continuar.'
      );
    }

    await updateAssistantJobStage(db, jobId, 'Analisando entregas anteriores e montando contexto...');

    const previousSubmissions: PreviousSubmissionInput[] = [];
    for (const prev of otherAssignments.slice(0, 3)) {
      const prevAtts: ExtractedAttachmentText[] = [];
      if (tokenAuth.token && Array.isArray(prev.attachments)) {
        for (const att of prev.attachments.slice(0, 1)) {
          if (typeof att?.id !== 'number') continue;
          const extracted = await downloadAndExtractCanvasAttachment(
            att.id,
            String(att.display_name || 'anexo'),
            String(att.content_type || 'application/octet-stream'),
            tokenAuth.token,
            onUnauthorized,
            { includeVision: false }
          );
          if (extracted.attachment.status === 'ok') prevAtts.push(extracted.attachment);
        }
      }
      previousSubmissions.push({
        assignment_id: Number(prev.canvas_id),
        name: String(prev.name || ''),
        submitted_at: prev.submitted_at ?? prev.due_at ?? null,
        score: typeof prev.score === 'number' ? prev.score : null,
        points_possible: typeof prev.points_possible === 'number' ? prev.points_possible : null,
        grade: prev.grade ?? null,
        submitted_text: typeof prev.submission_body === 'string' ? prev.submission_body : null,
        attachments_text: prevAtts,
        comments: Array.isArray(prev.submission_comments) ? prev.submission_comments : [],
        rubric_assessment: prev.rubric_assessment ?? null,
        rubric: Array.isArray(prev.rubric) ? prev.rubric : [],
      });
    }

    const groupMembers = understanding.isGroup
      ? Array.isArray(requestedGroupMembers) && requestedGroupMembers.length > 0
        ? cleanGroupMembers(requestedGroupMembers)
        : Array.isArray(existingDeliverable?.group_members) && existingDeliverable.group_members.length > 0
          ? existingDeliverable.group_members
          : Array.isArray(course?.group_members)
            ? course.group_members
            : []
      : [];

    const studentName = String(
      requestedStudentName || existingDeliverable?.student_name || tokenAuth.doc?.canvas_user_name || ''
    ).trim();

    const repoTextSources = [
      typeof assignment.description === 'string' ? assignment.description : '',
      ...assignmentAttachments.map((a) => a.text),
      manualStatement,
      customInstructions,
      typeof course?.my_project === 'string' ? course.my_project : '',
    ];
    let publicRepos = [] as Awaited<ReturnType<typeof fetchPublicGithubContexts>>;
    if (extractPublicGithubUrls(repoTextSources).length > 0) {
      await updateAssistantJobStage(db, jobId, 'Consultando repositórios públicos do GitHub...');
      publicRepos = await fetchPublicGithubContexts(repoTextSources);
    }

    const builtContext = buildDeliverableContext({
      courseName: String(course?.name || assignment.course_name || ''),
      assignment: assignment as unknown as AssignmentRecord,
      assignmentAttachments,
      publicRepos,
      manualStatement: manualStatement || null,
      myProject: typeof course?.my_project === 'string' ? course.my_project : null,
      coursePages: coursePages.map((p) => ({
        title: String(p.title || ''),
        body: typeof p.body === 'string' ? p.body : '',
        html_url: p.html_url ?? null,
      })),
      courseFiles: courseFiles.map((f) => ({
        display_name: String(f.display_name || f.filename || ''),
        origin_path: String(f.origin_path || 'Raiz'),
      })),
      previousSubmissions,
      previousPartApproved,
      teacherLessons: (lessons as unknown as CourseLessonSummary) ?? null,
      groupMembers,
      studentName: studentName || null,
      isHandwritten: understanding.isHandwritten,
      isGroup: understanding.isGroup,
      detectedQuestions: understanding.questions,
      visionPagesUsed: visionPages.length,
    });

    await updateAssistantJobStage(db, jobId, 'Gerando entrega com IA...');

    const generated = await generateDeliverable({
      context: builtContext,
      visionImages: visionPages,
      preferredProvider,
      customInstructions,
      textSize,
    });

    await updateAssistantJobStage(db, jobId, 'Salvando rascunho...');

    const finishedAt = new Date();
    const latestDeliverable = await db
      .collection('puc_deliverables')
      .findOne({ course_id: cid, assignment_id: aid });
    const prevVersions = Array.isArray(latestDeliverable?.versions)
      ? latestDeliverable.versions
      : Array.isArray(existingDeliverable?.versions)
        ? existingDeliverable.versions
        : [];
    const versionNumber = prevVersions.length + 1;
    const newVersion = {
      version: versionNumber,
      createdAt: finishedAt.toISOString(),
      provider: generated.provider,
      providerLabel: generated.providerLabel,
      model: generated.model,
      source: 'ai_generation',
      markdown: generated.text,
    };
    const updatedVersions = [...prevVersions, newVersion].slice(-15);

    // Novo ciclo: geração inicia como 'rascunho' (só vira 'entrega_gerada' após validar + commit no GitHub!)
    const initialStatus: DeliverableStatus = 'rascunho';

    await db.collection('puc_deliverables').updateOne(
      { course_id: cid, assignment_id: aid },
      {
        $set: {
          course_id: cid,
          course_name: String(course?.name || assignment.course_name || ''),
          assignment_id: aid,
          assignment_name: String(assignment.name || ''),
          status: initialStatus,
          current_markdown: generated.text,
          content_hash: sha256Text(generated.text),
          is_handwritten: builtContext.isHandwritten,
          is_group: builtContext.isGroup,
          expected_question_numbers: builtContext.detectedQuestions.questionNumbers,
          completeness: generated.completeness,
          used_sources: builtContext.usedSources,
          validation_warnings: generated.validation.warnings,
          student_name: studentName,
          group_members: groupMembers,
          last_provider: generated.provider,
          last_model: generated.model,
          versions: updatedVersions,
          updated_at: finishedAt,
        },
        $setOnInsert: {
          created_at: finishedAt,
        },
      },
      { upsert: true }
    );

    const jobResult: AssistantGenerationJobResult = {
      status: initialStatus,
      statusLabel: DELIVERABLE_STATUS_LABEL[initialStatus],
      provider: generated.provider,
      providerLabel: generated.providerLabel,
      model: generated.model,
      visionPagesUsed: generated.visionPagesUsed,
      completeness: generated.completeness,
      validationWarnings: generated.validation.warnings,
    };

    await db.collection('puc_assistant_jobs').updateOne(
      { job_id: jobId },
      {
        $set: {
          status: 'completed' as AssistantGenerationJobStatus,
          stage: 'Entrega gerada com sucesso',
          error: null,
          result: jobResult,
          finished_at: finishedAt,
          updated_at: finishedAt,
        },
      }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erro ao gerar entrega.';
    console.error(`[puc/assistant/generate] job ${jobId} (${cid}/${aid}) falhou:`, msg);
    const failedAt = new Date();
    await db
      .collection('puc_assistant_jobs')
      .updateOne(
        { job_id: jobId },
        {
          $set: {
            status: 'failed' as AssistantGenerationJobStatus,
            stage: 'Falha na geração',
            error: msg,
            finished_at: failedAt,
            updated_at: failedAt,
          },
        }
      )
      .catch(() => undefined);
  } finally {
    if (activeAssistantJobs.get(key) === jobId) {
      activeAssistantJobs.delete(key);
    }
  }
}

export function createPucAssistantRouter(
  pucAuth: (req: Request, res: Response, next: NextFunction) => void
): Router {
  const r = Router();

  const downloadAuth = (req: Request, res: Response, next: NextFunction): void => {
    const dt = typeof req.query.dt === 'string' ? req.query.dt : '';
    const cleanPath = req.originalUrl.split('?')[0];
    if (dt && verifyDownloadToken(dt, cleanPath)) {
      next();
      return;
    }
    pucAuth(req, res, next);
  };

  // ---- Exportações em memória (suportam ?dt= download token) ----

  // GET /api/puc/assistant/deliverables/:cid/:aid/export.pdf
  r.get('/deliverables/:cid/:aid/export.pdf', downloadAuth, async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const db = await getDb();
      const [deliverable, assignment, course, tokenDoc] = await Promise.all([
        db.collection('puc_deliverables').findOne({ course_id: cid, assignment_id: aid }),
        db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
        db.collection('canvas_courses').findOne({ canvas_id: cid }),
        db.collection('canvas_auth').findOne({ _id: 'puc' as any }),
      ]);

      if (!deliverable) {
        res.status(404).json({ error: 'entrega_nao_encontrada' });
        return;
      }

      const markdown = String(deliverable.current_markdown || '');
      const expectedNums: number[] = Array.isArray(deliverable.expected_question_numbers)
        ? deliverable.expected_question_numbers
        : [];
      const rawCompleteness = checkAnswerCompleteness(expectedNums, markdown);
      const effectiveCompleteness = deliverable.completeness_overridden
        ? { ...rawCompleteness, passed: true }
        : rawCompleteness;
      const isInlinePreview = req.query.inline === '1' || req.query.inline === 'true';
      const allowAgentPendingPdf =
        deliverable.status === 'enviado_a_verificar' && markdown.trim().length > 0;
      const gate = canExportDeliverable(deliverable.status, markdown, effectiveCompleteness);
      if (!gate.allowed && !allowAgentPendingPdf) {
        res.status(400).json({
          error: gate.reasons[0] || 'exportacao_bloqueada',
          reasons: gate.reasons,
          pendingPlaceholders: gate.pendingPlaceholders,
        });
        return;
      }

      const courseName = String(course?.name || assignment?.course_name || `Curso ${cid}`);
      const assignmentName = String(assignment?.name || deliverable.assignment_name || `Trabalho ${aid}`);
      const isGroup = Boolean(deliverable.is_group);

      // Se já publicada no GitHub e o texto não mudou desde o commit, serve direto do GitHub
      const fromGithub = await tryFetchFromGithubIfUnchanged(db, deliverable, 'pdf');
      const pdfBuffer =
        fromGithub ||
        (await generateDeliverablePdfBuffer({
          courseName,
          assignmentName,
          studentName: String(deliverable.student_name || tokenDoc?.canvas_user_name || 'Aluno PUC Minas'),
          groupMembers: isGroup
            ? Array.isArray(deliverable.group_members) && deliverable.group_members.length > 0
              ? deliverable.group_members
              : Array.isArray(course?.group_members)
                ? course.group_members
                : []
            : [],
          markdown,
        }));

      const fileName = `${sanitizeSegment(assignmentName, `entrega-${aid}`)}.pdf`;
      const disposition = isInlinePreview ? 'inline' : 'attachment';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `${disposition}; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(pdfBuffer.length));
      res.send(pdfBuffer);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/deliverables/:cid/:aid/export.md
  r.get('/deliverables/:cid/:aid/export.md', downloadAuth, async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }
      const db = await getDb();
      const deliverable = await db
        .collection('puc_deliverables')
        .findOne({ course_id: cid, assignment_id: aid });
      if (!deliverable) {
        res.status(404).json({ error: 'entrega_nao_encontrada' });
        return;
      }

      const markdown = String(deliverable.current_markdown || '');
      const fileName = `${sanitizeSegment(String(deliverable.assignment_name || `entrega-${aid}`), `entrega-${aid}`)}.md`;
      const fromGithub = await tryFetchFromGithubIfUnchanged(db, deliverable, 'md');
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(fromGithub ? fromGithub.toString('utf8') : markdown);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/deliverables/:cid/:aid/export.zip
  r.get('/deliverables/:cid/:aid/export.zip', downloadAuth, async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }
      const db = await getDb();
      const deliverable = await db
        .collection('puc_deliverables')
        .findOne({ course_id: cid, assignment_id: aid });
      if (!deliverable) {
        res.status(404).json({ error: 'entrega_nao_encontrada' });
        return;
      }

      const markdown = String(deliverable.current_markdown || '');
      const assignmentName = String(deliverable.assignment_name || `entrega-${aid}`);
      const fromGithub = await tryFetchFromGithubIfUnchanged(db, deliverable, 'zip');
      const zipBuffer =
        fromGithub || (await generateDeliverableCodeZipBuffer({ assignmentName, markdown }));
      const fileName = `${sanitizeSegment(assignmentName, `entrega-${aid}`)}.zip`;

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.send(zipBuffer);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/deliverables/:cid/:aid/export.txt -> Modo copiar à mão (.txt)
  r.get('/deliverables/:cid/:aid/export.txt', downloadAuth, async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }
      const db = await getDb();
      const deliverable = await db
        .collection('puc_deliverables')
        .findOne({ course_id: cid, assignment_id: aid });
      if (!deliverable) {
        res.status(404).json({ error: 'entrega_nao_encontrada' });
        return;
      }

      const markdown = String(deliverable.current_markdown || '');
      const assignmentName = String(deliverable.assignment_name || `entrega-${aid}`);
      const courseName = String(deliverable.course_name || '');
      const fromGithub = await tryFetchFromGithubIfUnchanged(db, deliverable, 'txt');
      const txtContent = fromGithub
        ? fromGithub.toString('utf8')
        : formatHandwrittenCopyTxt(markdown, { courseName, assignmentName });

      const fileName = `${sanitizeSegment(assignmentName, `entrega-${aid}`)}-copiar-a-mao.txt`;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(txtContent);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/deliverables/:cid/:aid/export-print.html -> Página de impressão A4 (Modo copiar à mão)
  r.get('/deliverables/:cid/:aid/export-print.html', downloadAuth, async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }
      const db = await getDb();
      const deliverable = await db
        .collection('puc_deliverables')
        .findOne({ course_id: cid, assignment_id: aid });
      if (!deliverable) {
        res.status(404).json({ error: 'entrega_nao_encontrada' });
        return;
      }

      const html = generateHandwrittenPrintHtml({
        courseName: String(deliverable.course_name || `Curso ${cid}`),
        assignmentName: String(deliverable.assignment_name || `Trabalho ${aid}`),
        markdown: String(deliverable.current_markdown || ''),
      });

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(html);
    } catch (err) {
      next(err);
    }
  });

  // Demais rotas exigem autenticação padrão
  r.use(pucAuth);

  // GET /api/puc/assistant/providers
  r.get('/providers', (_req, res) => {
    res.json({
      providers: listConfiguredProviders(),
    });
  });

  // ---- Configuração e Teste do GitHub Privado ----

  // GET /api/puc/assistant/github/config -> status seguro (nunca devolve o token)
  r.get('/github/config', async (_req, res, next) => {
    try {
      const db = await getDb();
      const status = await getGithubConfigStatus(db, new Date(), true);
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/puc/assistant/github/test -> valida token, exige repo PRIVADO e escrita
  r.post('/github/test', async (req, res, next) => {
    try {
      const rateKey = req.user?.email || req.ip || 'api-token';
      if (!checkGithubRateLimit(rateKey)) {
        res.status(429).json({ error: 'Muitas requisições ao GitHub. Aguarde alguns minutos.' });
        return;
      }

      const db = await getDb();
      const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      let token = rawToken;
      let owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
      let repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
      let branch = typeof req.body?.branch === 'string' && req.body.branch.trim() ? req.body.branch.trim() : 'main';

      if (!token) {
        const saved = await getGithubTokenAndConfig(db);
        if (!saved.token || !saved.doc) {
          res.status(400).json({ error: 'Informe um token fine-grained do GitHub para testar.' });
          return;
        }
        token = saved.token;
        if (!owner) owner = saved.doc.owner;
        if (!repo) repo = saved.doc.repo;
        if (!req.body?.branch && saved.doc.branch) branch = saved.doc.branch;
      }

      const result = await testGithubConnection(
        { token, owner, repo, branch },
        {
          onAuthError: rawToken ? undefined : (st) => markGithubAuthError(db, st),
        }
      );
      res.json(result);
    } catch (err) {
      if (err instanceof GithubApiError) {
        const msg =
          err.status === 401
            ? 'Token do GitHub inválido ou expirado (401).'
            : err.status === 403
              ? 'Token sem permissão de acesso/escrita no repositório (403).'
              : err.status === 404
                ? 'Repositório não encontrado ou token sem permissão para vê-lo (404).'
                : err.message;
        res.status(400).json({ error: msg });
        return;
      }
      if (err instanceof Error) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // POST /api/puc/assistant/github/config -> valida (repo privado + escrita) e salva criptografado
  r.post('/github/config', async (req, res, next) => {
    try {
      const rateKey = req.user?.email || req.ip || 'api-token';
      if (!checkGithubRateLimit(rateKey)) {
        res.status(429).json({ error: 'Muitas requisições ao GitHub. Aguarde alguns minutos.' });
        return;
      }

      const db = await getDb();
      const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      const owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
      const repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
      const branch =
        typeof req.body?.branch === 'string' && req.body.branch.trim() ? req.body.branch.trim() : 'main';
      const autoPublish = Boolean(req.body?.autoPublish);

      let expiresAt: Date | null | undefined = undefined;
      if (req.body?.expiresAt === '' || req.body?.expiresAt === null) {
        expiresAt = null;
      } else if (typeof req.body?.expiresAt === 'string' && req.body.expiresAt.trim()) {
        const parsed = new Date(req.body.expiresAt.trim());
        if (Number.isNaN(parsed.getTime())) {
          res.status(400).json({ error: 'Data de expiração inválida.' });
          return;
        }
        expiresAt = parsed;
      }

      let tokenToValidate = rawToken;
      if (!tokenToValidate) {
        const saved = await getGithubTokenAndConfig(db);
        if (!saved.token) {
          res.status(400).json({ error: 'Informe um token fine-grained do GitHub.' });
          return;
        }
        tokenToValidate = saved.token;
      }

      // Garante que o repositório existe, é PRIVADO e aceita escrita antes de salvar
      await testGithubConnection({ token: tokenToValidate, owner, repo, branch });

      const status = await saveGithubConfig(db, {
        plainToken: rawToken || undefined,
        owner,
        repo,
        branch,
        autoPublish,
        expiresAt,
      });

      res.json({ ok: true, config: status });
    } catch (err) {
      if (err instanceof GithubApiError || err instanceof Error) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // POST /api/puc/assistant/deliverables/:cid/:aid/publish-github -> publica entrega pronta em commit atômico
  r.post('/deliverables/:cid/:aid/publish-github', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const rateKey = req.user?.email || req.ip || 'api-token';
      if (!checkGithubRateLimit(rateKey)) {
        res.status(429).json({ error: 'Limite de publicações no GitHub atingido. Aguarde alguns minutos.' });
        return;
      }

      const db = await getDb();
      const published = await executeGithubPublish(db, cid, aid);
      res.json({ ok: true, ...published });
    } catch (err: any) {
      if (typeof err?.httpStatus === 'number') {
        res.status(err.httpStatus).json({
          error: err.message,
          ...(err.reasons ? { reasons: err.reasons } : {}),
          ...(err.pendingPlaceholders ? { pendingPlaceholders: err.pendingPlaceholders } : {}),
        });
        return;
      }
      if (err instanceof GithubApiError) {
        res.status(err.status === 401 || err.status === 403 ? err.status : 502).json({ error: err.message });
        return;
      }
      if (err instanceof Error) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // GET /api/puc/assistant/summary -> entregas aguardando revisão + prontas para enviar no Canvas
  r.get('/summary', async (_req, res, next) => {
    try {
      const db = await getDb();
      const now = new Date();
      const [awaitingDocs, generatedDocs, activeJobDocs] = await Promise.all([
        db
          .collection('puc_deliverables')
          .find(
            { status: { $in: ['rascunho', 'enviado_a_verificar', 'revisada_por_mim', 'validada', 'pronta'] } },
            {
              projection: {
                course_id: 1,
                course_name: 1,
                assignment_id: 1,
                assignment_name: 1,
                status: 1,
                updated_at: 1,
                current_markdown: 1,
              },
            }
          )
          .sort({ updated_at: -1 })
          .limit(30)
          .toArray(),
        db
          .collection('puc_deliverables')
          .find(
            { status: 'entrega_gerada' },
            {
              projection: {
                course_id: 1,
                course_name: 1,
                assignment_id: 1,
                assignment_name: 1,
                status: 1,
                last_published_url: 1,
                last_published_version: 1,
                updated_at: 1,
              },
            }
          )
          .sort({ updated_at: -1 })
          .limit(50)
          .toArray(),
        getActiveAssistantJobs(db),
      ]);

      let readyToSubmitItems: Array<{
        courseId: number;
        courseName: string;
        assignmentId: number;
        assignmentName: string;
        githubUrl: string | null;
        version: number | null;
        dueAt: unknown;
        htmlUrl: string | null;
      }> = [];

      if (generatedDocs.length > 0) {
        const pairFilters = generatedDocs.map((d) => ({
          course_id: Number(d.course_id),
          canvas_id: Number(d.assignment_id),
        }));
        const matchedAssignments = await db
          .collection('canvas_assignments')
          .find({ $or: pairFilters })
          .toArray();
        const aByKey = new Map(matchedAssignments.map((a) => [`${a.course_id}:${a.canvas_id}`, a]));

        for (const d of generatedDocs) {
          const a = aByKey.get(`${d.course_id}:${d.assignment_id}`);
          if (!a) continue;
          const canvasSt = classifyDeliveryStatus(a as any, now);
          if (isReadyToSubmitInCanvas('entrega_gerada', canvasSt)) {
            readyToSubmitItems.push({
              courseId: Number(d.course_id),
              courseName: String(d.course_name || a.course_name || ''),
              assignmentId: Number(d.assignment_id),
              assignmentName: String(d.assignment_name || a.name || ''),
              githubUrl: d.last_published_url ?? null,
              version: d.last_published_version ?? null,
              dueAt: a.due_at ?? null,
              htmlUrl: a.html_url ?? null,
            });
          }
        }
      }

      res.json({
        awaitingReviewCount: awaitingDocs.length,
        readyToSubmitCount: readyToSubmitItems.length,
        readyToSubmitItems,
        activeGenerations: activeJobDocs.map(serializeAssistantJob),
        items: awaitingDocs.map((d) => {
          const normSt = normalizeDeliverableStatus(d.status);
          return {
            courseId: Number(d.course_id),
            courseName: String(d.course_name || ''),
            assignmentId: Number(d.assignment_id),
            assignmentName: String(d.assignment_name || ''),
            status: normSt,
            statusLabel: DELIVERABLE_STATUS_LABEL[normSt],
            pendingPlaceholdersCount: findPendingPlaceholders(String(d.current_markdown || '')).length,
            updatedAt: d.updated_at ?? null,
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/projects?courseId=... -> projetos multi-parte com linha do tempo
  r.get('/projects', async (req, res, next) => {
    try {
      const db = await getDb();
      const filter: Record<string, unknown> = {};
      if (typeof req.query.courseId === 'string' && req.query.courseId.trim()) {
        const cid = parseNumericId(req.query.courseId.trim());
        if (!cid) {
          res.status(400).json({ error: 'course_id_invalido' });
          return;
        }
        filter.course_id = cid;
      }

      const projects = await db
        .collection('puc_projects')
        .find(filter)
        .sort({ course_id: 1, title: 1 })
        .toArray();

      if (projects.length === 0) {
        res.json([]);
        return;
      }

      const courseIds = Array.from(new Set(projects.map((p) => Number(p.course_id))));
      const [assignments, deliverables, courses] = await Promise.all([
        db.collection('canvas_assignments').find({ course_id: { $in: courseIds } }).toArray(),
        db.collection('puc_deliverables').find({ course_id: { $in: courseIds } }).toArray(),
        db.collection('canvas_courses').find({ canvas_id: { $in: courseIds } }).toArray(),
      ]);

      const assignmentByKey = new Map(assignments.map((a) => [`${a.course_id}:${a.canvas_id}`, a]));
      const deliverableByKey = new Map(deliverables.map((d) => [`${d.course_id}:${d.assignment_id}`, d]));
      const courseById = new Map(courses.map((c) => [Number(c.canvas_id), c]));
      const now = new Date();

      const mapped = projects.map((proj) => {
        const course = courseById.get(Number(proj.course_id));
        const aiAllowed = course?.ai_allowed !== false;
        const parts = (Array.isArray(proj.parts) ? proj.parts : []).map((part: any) => {
          const aDoc = assignmentByKey.get(`${proj.course_id}:${part.assignment_id}`) as unknown as AssignmentRecord | undefined;
          const depDoc = part.depends_on
            ? (assignmentByKey.get(`${proj.course_id}:${part.depends_on}`) as unknown as AssignmentRecord | undefined)
            : null;
          const delDoc = deliverableByKey.get(`${proj.course_id}:${part.assignment_id}`);

          const timelineState = aDoc
            ? computePartTimelineState({
                assignment: aDoc,
                dependsOnAssignment: depDoc ?? null,
                deliverableStatus: (delDoc?.status as DeliverableStatus | undefined) ?? null,
                now,
              })
            : 'bloqueada';

          return {
            assignmentId: Number(part.assignment_id),
            name: String(aDoc?.name || part.name || ''),
            order: Number(part.order || 1),
            dependsOn: typeof part.depends_on === 'number' ? part.depends_on : null,
            dueAt: aDoc?.due_at ?? part.due_at ?? null,
            suggestedStartAt: part.suggested_start_at ?? null,
            suggestedReviewAt: part.suggested_review_at ?? null,
            timelineState,
            timelineLabel: PART_TIMELINE_LABEL[timelineState],
            deliverableStatus: (delDoc?.status as DeliverableStatus | undefined) ?? null,
            score: typeof aDoc?.score === 'number' ? aDoc.score : null,
            pointsPossible: typeof aDoc?.points_possible === 'number' ? aDoc.points_possible : null,
            grade: aDoc?.grade ?? null,
            htmlUrl: aDoc?.html_url ?? null,
          };
        });

        return {
          projectId: String(proj.project_id),
          courseId: Number(proj.course_id),
          courseName: String(proj.course_name || course?.name || ''),
          title: String(proj.title || 'Projeto multi-parte'),
          manual: Boolean(proj.manual),
          aiAllowed,
          parts,
        };
      });

      res.json(mapped);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/courses/:cid/lessons
  r.get('/courses/:cid/lessons', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      if (!cid) {
        res.status(400).json({ error: 'course_id_invalido' });
        return;
      }
      const db = await getDb();
      const doc = await db.collection('puc_course_lessons').findOne({ course_id: cid });
      res.json(
        doc || {
          course_id: cid,
          charged_points: [],
          recurring_issues: [],
          strengths: [],
          raw_notes: [],
          updated_at: null,
        }
      );
    } catch (err) {
      next(err);
    }
  });

  // PATCH /api/puc/assistant/assignments/:cid/:aid/classification -> override manual multi_part vs one_shot
  r.patch('/assignments/:cid/:aid/classification', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const kind: AssignmentKind | null =
        req.body?.assignmentKind === 'multi_part' || req.body?.assignmentKind === 'one_shot'
          ? req.body.assignmentKind
          : null;
      if (!kind) {
        res.status(400).json({ error: 'assignment_kind_invalido' });
        return;
      }

      const db = await getDb();
      const [course, target] = await Promise.all([
        db.collection('canvas_courses').findOne({ canvas_id: cid }),
        db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
      ]);
      if (!target) {
        res.status(404).json({ error: 'trabalho_nao_encontrado' });
        return;
      }

      const projectId =
        kind === 'multi_part'
          ? typeof req.body?.projectId === 'string' && req.body.projectId.trim()
            ? req.body.projectId.trim().slice(0, 80)
            : `proj-${cid}-manual`
          : null;

      await db.collection('canvas_assignments').updateOne(
        { course_id: cid, canvas_id: aid },
        {
          $set: {
            assignment_kind: kind,
            assignment_kind_manual: true,
            project_id: projectId,
          },
        }
      );

      // Recomputar projetos do curso preservando todos os overrides manuais
      const [allAssignments, existingProjects] = await Promise.all([
        db.collection('canvas_assignments').find({ course_id: cid }).toArray(),
        db.collection('puc_projects').find({ course_id: cid }).toArray(),
      ]);

      const customTitle =
        typeof req.body?.projectTitle === 'string' && req.body.projectTitle.trim()
          ? req.body.projectTitle.trim().slice(0, 120)
          : null;

      const seededProjects = existingProjects.map((p: any) => ({ ...p }));
      if (projectId && customTitle) {
        const idx = seededProjects.findIndex((p: any) => p.project_id === projectId);
        if (idx >= 0) seededProjects[idx].title = customTitle;
        else seededProjects.push({ project_id: projectId, course_id: cid, course_name: String(course?.name || ''), title: customTitle, parts: [] });
      }

      const result = classifyAssignmentsForCourse(
        cid,
        String(course?.name || target.course_name || `Curso ${cid}`),
        allAssignments as unknown as AssignmentRecord[],
        seededProjects as unknown as MultiPartProjectSpec[]
      );

      const now = new Date();
      if (allAssignments.length > 0) {
        await db.collection('canvas_assignments').bulkWrite(
          allAssignments.map((doc: any) => {
            const cls = result.classifications.get(Number(doc.canvas_id));
            return {
              updateOne: {
                filter: { course_id: cid, canvas_id: Number(doc.canvas_id) },
                update: {
                  $set: {
                    assignment_kind: cls?.assignment_kind ?? 'one_shot',
                    project_id: cls?.project_id ?? null,
                    part_order: cls?.part_order ?? null,
                    depends_on: cls?.depends_on ?? null,
                  },
                },
              },
            };
          })
        );
      }

      const activeProjectIds = result.projects.map((p) => p.project_id);
      if (result.projects.length > 0) {
        await db.collection('puc_projects').bulkWrite(
          result.projects.map((proj) => ({
            updateOne: {
              filter: { course_id: cid, project_id: proj.project_id },
              update: {
                $set: {
                  course_id: cid,
                  course_name: proj.course_name,
                  project_id: proj.project_id,
                  title: proj.title,
                  manual: Boolean(proj.manual),
                  parts: proj.parts,
                  updated_at: now,
                },
                $setOnInsert: { created_at: now },
              },
              upsert: true,
            },
          }))
        );
      }
      await db.collection('puc_projects').deleteMany({ course_id: cid, project_id: { $nin: activeProjectIds } });

      const updatedCls = result.classifications.get(aid);
      res.json({
        ok: true,
        assignmentKind: updatedCls?.assignment_kind ?? kind,
        projectId: updatedCls?.project_id ?? null,
        partOrder: updatedCls?.part_order ?? null,
        dependsOn: updatedCls?.depends_on ?? null,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/deliverables/:cid/:aid -> carrega workspace completo da entrega
  r.get('/deliverables/:cid/:aid', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const db = await getDb();
      const [assignment, course, deliverable, lessons, tokenDoc, githubStatus, latestGenerationJob] = await Promise.all([
        db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
        db.collection('canvas_courses').findOne({ canvas_id: cid }),
        db.collection('puc_deliverables').findOne({ course_id: cid, assignment_id: aid }),
        db.collection('puc_course_lessons').findOne({ course_id: cid }),
        db.collection('canvas_auth').findOne({ _id: 'puc' as any }),
        getGithubConfigStatus(db),
        getLatestAssistantJob(db, cid, aid),
      ]);

      if (!assignment) {
        res.status(404).json({ error: 'trabalho_nao_encontrado' });
        return;
      }

      const assignmentKind: AssignmentKind =
        assignment.assignment_kind === 'multi_part' ? 'multi_part' : 'one_shot';
      const now = new Date();

      let projectPayload: any = null;
      let canGenerateCheck = { allowed: true, state: 'liberada' as string, reason: undefined as string | undefined };

      if (assignmentKind === 'multi_part' && assignment.project_id) {
        const proj = await db
          .collection('puc_projects')
          .findOne({ course_id: cid, project_id: assignment.project_id });
        if (proj) {
          const [projAssignments, projDeliverables] = await Promise.all([
            db.collection('canvas_assignments').find({ course_id: cid }).toArray(),
            db.collection('puc_deliverables').find({ course_id: cid }).toArray(),
          ]);
          const aMap = new Map(projAssignments.map((a) => [Number(a.canvas_id), a]));
          const dMap = new Map(projDeliverables.map((d) => [Number(d.assignment_id), d]));

          const parts = (Array.isArray(proj.parts) ? proj.parts : []).map((part: any) => {
            const pDoc = aMap.get(Number(part.assignment_id)) as unknown as AssignmentRecord | undefined;
            const depDoc = part.depends_on
              ? (aMap.get(Number(part.depends_on)) as unknown as AssignmentRecord | undefined)
              : null;
            const pDel = dMap.get(Number(part.assignment_id));
            const st = pDoc
              ? computePartTimelineState({
                  assignment: pDoc,
                  dependsOnAssignment: depDoc ?? null,
                  deliverableStatus: (pDel?.status as DeliverableStatus | undefined) ?? null,
                  now,
                })
              : 'bloqueada';

            return {
              assignmentId: Number(part.assignment_id),
              name: String(pDoc?.name || part.name || ''),
              order: Number(part.order || 1),
              dependsOn: typeof part.depends_on === 'number' ? part.depends_on : null,
              dueAt: pDoc?.due_at ?? part.due_at ?? null,
              suggestedStartAt: part.suggested_start_at ?? null,
              suggestedReviewAt: part.suggested_review_at ?? null,
              timelineState: st,
              timelineLabel: PART_TIMELINE_LABEL[st],
              deliverableStatus: (pDel?.status as DeliverableStatus | undefined) ?? null,
              score: typeof pDoc?.score === 'number' ? pDoc.score : null,
              pointsPossible: typeof pDoc?.points_possible === 'number' ? pDoc.points_possible : null,
              grade: pDoc?.grade ?? null,
              htmlUrl: pDoc?.html_url ?? null,
            };
          });

          const thisPart = parts.find((p: any) => p.assignmentId === aid);
          const depDoc = thisPart?.dependsOn
            ? (aMap.get(thisPart.dependsOn) as unknown as AssignmentRecord | undefined)
            : null;
          canGenerateCheck = canGenerateForPart({
            assignment: assignment as unknown as AssignmentRecord,
            dependsOnAssignment: depDoc ?? null,
            deliverableStatus: (deliverable?.status as DeliverableStatus | undefined) ?? null,
            now,
          }) as any;

          projectPayload = {
            projectId: String(proj.project_id),
            title: String(proj.title || 'Projeto multi-parte'),
            manual: Boolean(proj.manual),
            parts,
          };
        }
      }

      const currentMarkdown = String(deliverable?.current_markdown || '');
      const normStatus = deliverable ? normalizeDeliverableStatus(deliverable.status) : null;
      const expectedNums: number[] = Array.isArray(deliverable?.expected_question_numbers)
        ? deliverable.expected_question_numbers
        : [];
      const rawCompleteness = deliverable
        ? checkAnswerCompleteness(expectedNums, currentMarkdown)
        : null;
      const completenessOverridden = Boolean(deliverable?.completeness_overridden);
      const effectiveCompleteness =
        rawCompleteness && completenessOverridden
          ? { ...rawCompleteness, passed: true }
          : rawCompleteness;
      const exportGate = deliverable
        ? canExportDeliverable(normStatus, currentMarkdown, effectiveCompleteness)
        : { allowed: false, reasons: ['Gere a entrega primeiro.'], pendingPlaceholders: [] };
      const publishGate = deliverable
        ? canPublishDeliverable(normStatus, currentMarkdown, effectiveCompleteness)
        : { allowed: false, reasons: ['Gere e valide a entrega primeiro.'], pendingPlaceholders: [] };
      const codeFiles = currentMarkdown ? extractCodeFilesFromMarkdown(currentMarkdown) : [];
      const canvasDeliveryStatus = classifyDeliveryStatus(assignment as any, now);

      res.json({
        course: {
          id: cid,
          name: String(course?.name || assignment.course_name || ''),
          aiAllowed: course?.ai_allowed !== false,
          myProject: typeof course?.my_project === 'string' ? course.my_project : '',
          groupMembers: Array.isArray(course?.group_members) ? course.group_members : [],
        },
        studentName: String(
          deliverable?.student_name || tokenDoc?.canvas_user_name || ''
        ),
        assignment: {
          id: aid,
          courseId: cid,
          name: String(assignment.name || ''),
          description: assignment.description ?? null,
          dueAt: assignment.due_at ?? null,
          pointsPossible: assignment.points_possible ?? null,
          submissionTypes: Array.isArray(assignment.submission_types) ? assignment.submission_types : [],
          htmlUrl: assignment.html_url ?? null,
          score: typeof assignment.score === 'number' ? assignment.score : null,
          grade: assignment.grade ?? null,
          deliveryStatus: canvasDeliveryStatus,
          rubric: Array.isArray(assignment.rubric) ? assignment.rubric : [],
          submissionComments: Array.isArray(assignment.submission_comments)
            ? assignment.submission_comments
            : [],
          assignmentKind,
          assignmentKindManual: Boolean(assignment.assignment_kind_manual),
          projectId: assignment.project_id ?? null,
        },
        project: projectPayload,
        canGenerate: course?.ai_allowed !== false && canGenerateCheck.allowed,
        generateBlockedReason:
          course?.ai_allowed === false
            ? 'IA desabilitada para este curso.'
            : canGenerateCheck.reason || null,
        lessons: lessons || null,
        deliverable: deliverable && normStatus
          ? {
              status: normStatus,
              statusLabel: DELIVERABLE_STATUS_LABEL[normStatus],
              readyToSubmit: isReadyToSubmitInCanvas(normStatus, canvasDeliveryStatus),
              isHandwritten: Boolean(deliverable.is_handwritten),
              isGroup: Boolean(deliverable.is_group),
              currentMarkdown,
              completeness: rawCompleteness,
              completenessOverridden,
              usedSources: Array.isArray(deliverable.used_sources) ? deliverable.used_sources : [],
              validationWarnings: Array.isArray(deliverable.validation_warnings)
                ? deliverable.validation_warnings
                : [],
              groupMembers: Array.isArray(deliverable.group_members)
                ? deliverable.group_members
                : Array.isArray(course?.group_members)
                  ? course.group_members
                  : [],
              versions: Array.isArray(deliverable.versions) ? deliverable.versions : [],
              publications: Array.isArray(deliverable.publications) ? deliverable.publications : [],
              lastPublishedUrl: deliverable.last_published_url ?? null,
              lastPublishedFolderUrl: deliverable.last_published_folder_url ?? null,
              lastPublishedVersion: deliverable.last_published_version ?? null,
              lastPublishedAt: deliverable.last_published_at ?? null,
              hasPendingGithub:
                Array.isArray(deliverable.pending_github_paths) && deliverable.pending_github_paths.length > 0,
              pendingHtmlUrl: deliverable.pending_html_url ?? null,
              pendingFolderUrl: deliverable.pending_folder_url ?? null,
              statementChanged: Boolean(deliverable.statement_changed),
              generatedByAgent: Boolean(deliverable.generated_by_agent),
              estimatedCostUsd:
                typeof deliverable.estimated_cost_usd === 'number' ? deliverable.estimated_cost_usd : null,
              hasUnpublishedChanges: Boolean(
                deliverable.last_published_hash &&
                  deliverable.last_published_hash !== sha256Text(currentMarkdown)
              ),
              lastReview: deliverable.last_review ?? null,
              hasCodeFiles: codeFiles.length > 0,
              codeFilesCount: codeFiles.length,
              exportGate,
              publishGate,
              updatedAt: deliverable.updated_at ?? null,
            }
          : null,
        github: githubStatus,
        generationJob: latestGenerationJob ? serializeAssistantJob(latestGenerationJob) : null,
        providers: listConfiguredProviders(),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/puc/assistant/deliverables/:cid/:aid/generate-status -> status da geração em segundo plano
  r.get('/deliverables/:cid/:aid/generate-status', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const db = await getDb();
      const latestJob = await getLatestAssistantJob(db, cid, aid);
      res.json({
        ok: true,
        job: latestJob ? serializeAssistantJob(latestJob) : null,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/puc/assistant/deliverables/:cid/:aid/understand -> Etapa 1 obrigatória ("O que entendi")
  r.post('/deliverables/:cid/:aid/understand', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const db = await getDb();
      const [course, assignment, lessons, tokenAuth, pagesCount, prevSubsCount] = await Promise.all([
        db.collection('canvas_courses').findOne({ canvas_id: cid }),
        db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
        db.collection('puc_course_lessons').findOne({ course_id: cid }),
        getCanvasToken(db),
        db.collection('canvas_pages').countDocuments({ course_id: cid }),
        db.collection('canvas_assignments').countDocuments({
          course_id: cid,
          canvas_id: { $ne: aid },
          $or: [{ workflow_state: 'graded' }, { submitted_at: { $ne: null } }],
        }),
      ]);

      if (!assignment) {
        res.status(404).json({ error: 'trabalho_nao_encontrado' });
        return;
      }

      const onUnauthorized = async () => {
        await markCanvasToken401(db);
      };

      const { attachments } = await collectStatementAttachments(
        assignment,
        tokenAuth.token,
        onUnauthorized,
        { includeVision: false }
      );

      const manualStatement =
        typeof req.body?.manualStatement === 'string' ? req.body.manualStatement.trim() : '';

      const understanding = buildUnderstandingSummary({
        courseId: cid,
        courseName: String(course?.name || assignment.course_name || `Curso ${cid}`),
        assignment: assignment as unknown as AssignmentRecord,
        attachments,
        manualStatement: manualStatement || null,
        myProject: typeof course?.my_project === 'string' ? course.my_project : null,
        previousSubmissionsCount: prevSubsCount,
        coursePagesCount: pagesCount,
        hasTeacherLessons: Boolean(
          lessons &&
            ((lessons.recurring_issues?.length || 0) > 0 || (lessons.charged_points?.length || 0) > 0)
        ),
      });

      res.json({ ok: true, understanding });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/puc/assistant/deliverables/:cid/:aid/generate -> Etapa 2 (inicia geração em segundo plano após confirmar "O que entendi")
  r.post('/deliverables/:cid/:aid/generate', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      if (req.body?.confirmedUnderstanding !== true) {
        res.status(400).json({
          error: 'Confirme primeiro o resumo "O que entendi" antes de gerar a entrega.',
        });
        return;
      }

      const db = await getDb();

      // Se já houver uma geração em andamento para este trabalho, retorna o job ativo sem duplicar
      const latestJob = await getLatestAssistantJob(db, cid, aid);
      if (latestJob && latestJob.status === 'running') {
        res.status(202).json({
          ok: true,
          background: true,
          alreadyRunning: true,
          job: serializeAssistantJob(latestJob),
        });
        return;
      }

      if (listConfiguredProviders().length === 0) {
        res.status(503).json({
          error:
            'Nenhum provedor de IA configurado (GEMINI_API_KEY, GROQ_API_KEY ou OPENROUTER_API_KEY).',
        });
        return;
      }

      const rateKey = req.user?.email || req.ip || 'api-token';
      if (!checkAiGenRateLimit(rateKey)) {
        res.status(429).json({ error: 'Limite de gerações atingido. Aguarde alguns minutos e tente novamente.' });
        return;
      }

      const [course, assignment, lessons, tokenAuth, existingDeliverable] = await Promise.all([
        db.collection('canvas_courses').findOne({ canvas_id: cid }),
        db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
        db.collection('puc_course_lessons').findOne({ course_id: cid }),
        getCanvasToken(db),
        db.collection('puc_deliverables').findOne({ course_id: cid, assignment_id: aid }),
      ]);

      if (!assignment) {
        res.status(404).json({ error: 'trabalho_nao_encontrado' });
        return;
      }
      if (course?.ai_allowed === false) {
        res.status(403).json({ error: 'IA desativada para este curso. Ative "IA permitida" para gerar entregas.' });
        return;
      }

      const now = new Date();
      let previousPartApproved: PreviousPartApprovedInput | null = null;

      // Gate rígido de dependência para projetos multi-parte (parte anterior CORRIGIDA no Canvas)
      if (assignment.assignment_kind === 'multi_part' && typeof assignment.depends_on === 'number') {
        const depDoc = (await db.collection('canvas_assignments').findOne({
          course_id: cid,
          canvas_id: assignment.depends_on,
        })) as unknown as AssignmentRecord | null;

        const gate = canGenerateForPart({
          assignment: assignment as unknown as AssignmentRecord,
          dependsOnAssignment: depDoc,
          deliverableStatus: (existingDeliverable?.status as DeliverableStatus | undefined) ?? null,
          now,
        });
        if (!gate.allowed) {
          res.status(409).json({ error: gate.reason || 'Parte anterior ainda não corrigida no Canvas.' });
          return;
        }

        if (depDoc) {
          const prevDel = await db
            .collection('puc_deliverables')
            .findOne({ course_id: cid, assignment_id: depDoc.canvas_id });
          previousPartApproved = {
            assignment_id: depDoc.canvas_id,
            name: depDoc.name,
            approved_markdown:
              (typeof prevDel?.current_markdown === 'string' && prevDel.current_markdown) ||
              sanitizeHtmlToText(depDoc.submission_body, 6000) ||
              null,
            score: depDoc.score ?? null,
            points_possible: depDoc.points_possible ?? null,
            grade: depDoc.grade ?? null,
            comments: depDoc.submission_comments ?? [],
            rubric_assessment: depDoc.rubric_assessment ?? null,
          };
        }
      }

      const manualStatement =
        typeof req.body?.manualStatement === 'string' ? req.body.manualStatement.trim() : '';
      const preferredProvider = parseProvider(req.body?.provider);
      const rawTextSize = req.body?.textSize;
      const textSize: 'grande' | 'medio' | 'pequeno' | 'curto' =
        rawTextSize === 'grande' || rawTextSize === 'medio' || rawTextSize === 'pequeno' || rawTextSize === 'curto'
          ? rawTextSize
          : 'medio';
      const customInstructions =
        typeof req.body?.instructions === 'string' ? req.body.instructions.trim().slice(0, 1500) : '';

      const key = assistantJobKey(cid, aid);
      const existingInMemory = activeAssistantJobs.get(key);
      if (existingInMemory) {
        const currentDoc = await db.collection('puc_assistant_jobs').findOne({ job_id: existingInMemory });
        if (currentDoc) {
          res.status(202).json({
            ok: true,
            background: true,
            alreadyRunning: true,
            job: serializeAssistantJob(currentDoc),
          });
          return;
        }
      }

      const jobId = crypto.randomUUID();
      const jobDoc = {
        job_id: jobId,
        course_id: cid,
        assignment_id: aid,
        course_name: String(course?.name || assignment.course_name || `Curso ${cid}`),
        assignment_name: String(assignment.name || `Trabalho ${aid}`),
        status: 'running' as AssistantGenerationJobStatus,
        stage: 'Iniciando geração em segundo plano...',
        error: null,
        result: null,
        started_at: now,
        finished_at: null,
        updated_at: now,
        created_at: now,
      };

      activeAssistantJobs.set(key, jobId);
      try {
        await db.collection('puc_assistant_jobs').insertOne(jobDoc);
      } catch (insertErr) {
        if (activeAssistantJobs.get(key) === jobId) {
          activeAssistantJobs.delete(key);
        }
        throw insertErr;
      }

      // Dispara geração desacoplada da requisição HTTP para continuar mesmo se o usuário sair da tela
      void runAssistantGenerationJob({
        db,
        jobId,
        cid,
        aid,
        course,
        assignment,
        lessons,
        tokenAuth,
        existingDeliverable,
        previousPartApproved,
        confirmedDivergence: req.body?.confirmedDivergence === true,
        manualStatement,
        preferredProvider,
        textSize,
        customInstructions,
        requestedGroupMembers: req.body?.groupMembers,
        requestedStudentName: typeof req.body?.studentName === 'string' ? req.body.studentName : undefined,
      });

      res.status(202).json({
        ok: true,
        background: true,
        alreadyRunning: false,
        job: serializeAssistantJob(jobDoc),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao iniciar geração da entrega.';
      if (msg.includes('Nenhum provedor de IA configurado')) {
        res.status(503).json({ error: msg });
        return;
      }
      next(err);
    }
  });

  // PATCH /api/puc/assistant/deliverables/:cid/:aid -> salva edição, status e integrantes do grupo
  r.patch('/deliverables/:cid/:aid', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const db = await getDb();
      const [existing, assignment, course] = await Promise.all([
        db.collection('puc_deliverables').findOne({ course_id: cid, assignment_id: aid }),
        db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
        db.collection('canvas_courses').findOne({ canvas_id: cid }),
      ]);

      if (!assignment) {
        res.status(404).json({ error: 'trabalho_nao_encontrado' });
        return;
      }

      if (req.body?.status === 'entrega_gerada') {
        res.status(400).json({
          error: 'O status "Entrega gerada" só é atribuído automaticamente após o commit confirmado no GitHub.',
        });
        return;
      }

      const now = new Date();
      const prevMarkdown = String(existing?.current_markdown || '');
      const nextMarkdown =
        typeof req.body?.markdown === 'string' ? req.body.markdown : prevMarkdown;

      const requestedStatus = parseEditableStatus(req.body?.status);
      const existingStatus = existing?.status ? normalizeDeliverableStatus(existing.status) : 'rascunho';

      // Se o texto de uma entrega já 'entrega_gerada' foi editado sem pedido explícito de validar, volta para 'revisada_por_mim'
      let nextStatus: DeliverableStatus =
        requestedStatus || transitionStatusOnEdit(existingStatus, prevMarkdown, nextMarkdown);

      const expectedNums: number[] = Array.isArray(existing?.expected_question_numbers)
        ? existing.expected_question_numbers
        : [];
      const completeness = checkAnswerCompleteness(expectedNums, nextMarkdown);
      const completenessOverridden =
        typeof req.body?.overrideCompleteness === 'boolean'
          ? req.body.overrideCompleteness
          : Boolean(existing?.completeness_overridden);
      const effectiveCompleteness = completenessOverridden
        ? { ...completeness, passed: true }
        : completeness;

      // Não permitir validar ('validada') se houver [PREENCHER] pendente ou questões faltando (salvo confirmação manual)
      if (nextStatus === 'validada') {
        const valGate = canValidateDeliverable(nextMarkdown, effectiveCompleteness);
        if (!valGate.allowed) {
          res.status(400).json({
            error: valGate.reasons[0] || 'Entrega não atende aos critérios de validação.',
            reasons: valGate.reasons,
            pendingPlaceholders: valGate.pendingPlaceholders,
            completeness,
          });
          return;
        }
      }

      const patch: Record<string, unknown> = {
        course_id: cid,
        course_name: String(course?.name || assignment.course_name || ''),
        assignment_id: aid,
        assignment_name: String(assignment.name || ''),
        current_markdown: nextMarkdown,
        content_hash: sha256Text(nextMarkdown),
        completeness,
        completeness_overridden: completenessOverridden,
        status: nextStatus,
        updated_at: now,
      };

      if (req.body?.groupMembers !== undefined) {
        patch.group_members = cleanGroupMembers(req.body.groupMembers);
      }
      if (typeof req.body?.studentName === 'string') {
        patch.student_name = req.body.studentName.trim().slice(0, 100);
      }

      let versions = Array.isArray(existing?.versions) ? existing.versions : [];
      if (req.body?.saveVersion === true && nextMarkdown.trim()) {
        versions = [
          ...versions,
          {
            version: versions.length + 1,
            createdAt: now.toISOString(),
            provider: 'manual',
            providerLabel: 'Edição manual',
            model: 'usuario',
            source: 'manual_edit',
            markdown: nextMarkdown,
          },
        ].slice(-15);
        patch.versions = versions;
      }

      await db.collection('puc_deliverables').updateOne(
        { course_id: cid, assignment_id: aid },
        {
          $set: patch,
          $setOnInsert: { created_at: now },
        },
        { upsert: true }
      );

      // Sincroniza o registro do agente quando o usuário altera para "verificado" (validada) ou edita
      if (nextStatus === 'validada') {
        await db.collection('puc_agent_records').updateOne(
          { course_id: cid, assignment_id: aid },
          {
            $set: {
              status: 'verificado',
              decision_reason: 'Verificado por você — clique em "Atualizar GitHub" para mover para a pasta da matéria',
              updated_at: now,
            },
          }
        );
      } else if (nextStatus === 'revisada_por_mim') {
        await db.collection('puc_agent_records').updateOne(
          { course_id: cid, assignment_id: aid, status: { $in: ['no_github', 'verificado', 'enviado_a_verificar'] } },
          {
            $set: {
              status: 'enviado_a_verificar',
              decision_reason: 'Editado por você — valide e clique em "Atualizar GitHub"',
              updated_at: now,
            },
          }
        );
      }

      // Publicação automática no GitHub ao validar (opção desligada por padrão na tela GitHub)
      let githubPublication: any = null;
      let githubWarning: string | null = null;
      if (nextStatus === 'validada') {
        const ghStatus = await getGithubConfigStatus(db);
        const alreadySameHash = existing?.last_published_hash === sha256Text(nextMarkdown);
        if (ghStatus.configured && ghStatus.autoPublish && !ghStatus.expired && !alreadySameHash) {
          try {
            const pubRes = await executeGithubPublish(db, cid, aid);
            githubPublication = pubRes.publication;
            nextStatus = pubRes.status; // 'entrega_gerada' somente após commit confirmado!
            versions = [];
          } catch (pubErr) {
            // Falha mantém status 'validada' e devolve mensagem de erro
            githubWarning =
              pubErr instanceof Error ? pubErr.message : 'Falha ao publicar automaticamente no GitHub.';
          }
        }
      }

      const exportGate = canExportDeliverable(nextStatus, nextMarkdown, effectiveCompleteness);
      const publishGate = canPublishDeliverable(nextStatus, nextMarkdown, effectiveCompleteness);
      const codeFiles = extractCodeFilesFromMarkdown(nextMarkdown);

      res.json({
        ok: true,
        status: nextStatus,
        statusLabel: DELIVERABLE_STATUS_LABEL[nextStatus],
        currentMarkdown: nextMarkdown,
        completeness,
        groupMembers: patch.group_members ?? existing?.group_members ?? [],
        versions,
        githubPublication,
        githubWarning,
        hasCodeFiles: codeFiles.length > 0,
        codeFilesCount: codeFiles.length,
        exportGate,
        publishGate,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/puc/assistant/deliverables/:cid/:aid/review -> Revisar com IA (2º passe por outro provedor)
  r.post('/deliverables/:cid/:aid/review', async (req, res, next) => {
    try {
      const cid = parseNumericId(req.params.cid);
      const aid = parseNumericId(req.params.aid);
      if (!cid || !aid) {
        res.status(400).json({ error: 'parametros_invalidos' });
        return;
      }

      const rateKey = req.user?.email || req.ip || 'api-token';
      if (!checkAiGenRateLimit(rateKey)) {
        res.status(429).json({ error: 'Limite de revisões atingido. Aguarde alguns minutos.' });
        return;
      }

      const db = await getDb();
      const [course, assignment, deliverable, lessons] = await Promise.all([
        db.collection('canvas_courses').findOne({ canvas_id: cid }),
        db.collection('canvas_assignments').findOne({ course_id: cid, canvas_id: aid }),
        db.collection('puc_deliverables').findOne({ course_id: cid, assignment_id: aid }),
        db.collection('puc_course_lessons').findOne({ course_id: cid }),
      ]);

      if (!assignment) {
        res.status(404).json({ error: 'trabalho_nao_encontrado' });
        return;
      }
      if (course?.ai_allowed === false) {
        res.status(403).json({ error: 'IA desativada para este curso.' });
        return;
      }

      const markdown =
        typeof req.body?.markdown === 'string' && req.body.markdown.trim()
          ? req.body.markdown
          : String(deliverable?.current_markdown || '');

      if (!markdown.trim()) {
        res.status(400).json({ error: 'Gere ou escreva a entrega antes de solicitar revisão com IA.' });
        return;
      }

      const preferredProvider = parseProvider(req.body?.provider);
      const excludeProvider =
        preferredProvider === 'auto' &&
        (deliverable?.last_provider === 'gemini' ||
          deliverable?.last_provider === 'groq' ||
          deliverable?.last_provider === 'openrouter')
          ? (deliverable.last_provider as ConcreteProviderId)
          : undefined;

      const review = await reviewDeliverable({
        deliverableMarkdown: markdown,
        assignmentName: String(assignment.name || ''),
        assignmentDescription: sanitizeHtmlToText(assignment.description, 5000),
        rubric: Array.isArray(assignment.rubric) ? assignment.rubric : [],
        teacherLessons: (lessons as unknown as CourseLessonSummary) ?? null,
        preferredProvider,
        excludeProvider,
      });

      const now = new Date();
      const reviewRecord = {
        ...review,
        reviewedAt: now.toISOString(),
      };

      await db.collection('puc_deliverables').updateOne(
        { course_id: cid, assignment_id: aid },
        {
          $set: {
            last_review: reviewRecord,
            updated_at: now,
          },
        }
      );

      res.json({ ok: true, review: reviewRecord });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao revisar entrega com IA.';
      if (msg.includes('Nenhum provedor de IA configurado')) {
        res.status(503).json({ error: msg });
        return;
      }
      next(err);
    }
  });

  return r;
}
