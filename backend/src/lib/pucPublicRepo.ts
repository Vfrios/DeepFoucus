export interface ParsedPublicGithubTarget {
  url: string;
  owner: string;
  repo: string;
  kind: 'repo' | 'tree' | 'blob';
  ref?: string;
  subpath: string;
}

export interface PublicRepoFetchedFile {
  path: string;
  content: string;
  size: number;
  truncated?: boolean;
}

export interface PublicRepoContextResult {
  url: string;
  owner: string;
  repo: string;
  ref?: string;
  subpath: string;
  status: 'ok' | 'error';
  error?: string;
  filesList: string[];
  files: PublicRepoFetchedFile[];
}

const VALID_GH_SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;
const IGNORED_OWNERS = new Set([
  'settings',
  'orgs',
  'topics',
  'explore',
  'marketplace',
  'features',
  'pricing',
  'about',
  'login',
  'signup',
  'notifications',
  'pulls',
  'issues',
  'sponsors',
  'enterprise',
  'security',
  'site',
]);
const IGNORED_REPO_SECTIONS = new Set([
  'issues',
  'pulls',
  'pull',
  'actions',
  'projects',
  'wiki',
  'security',
  'pulse',
  'graphs',
  'network',
  'settings',
  'releases',
  'tags',
  'commits',
  'commit',
  'compare',
  'discussions',
  'stargazers',
  'forks',
]);
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.github',
  'dist',
  'build',
  'target',
  'bin',
  'obj',
  'out',
  '.idea',
  '.vscode',
  '__pycache__',
  '.gradle',
  '.mvn',
  'vendor',
  'coverage',
  '.next',
  '.cache',
]);

const TEXT_EXTENSIONS = new Set([
  '.java',
  '.kt',
  '.kts',
  '.py',
  '.c',
  '.h',
  '.cpp',
  '.cc',
  '.cxx',
  '.hpp',
  '.cs',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.go',
  '.rs',
  '.rb',
  '.php',
  '.swift',
  '.dart',
  '.scala',
  '.r',
  '.sql',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.properties',
  '.gradle',
  '.md',
  '.markdown',
  '.txt',
  '.csv',
  '.tsv',
  '.sh',
  '.bash',
  '.bat',
  '.ps1',
  '.puml',
  '.mmd',
]);

const TEXT_FILENAMES = new Set([
  'readme',
  'readme.md',
  'readme.txt',
  'makefile',
  'dockerfile',
  'pom.xml',
  'build.gradle',
  'settings.gradle',
  'package.json',
  'requirements.txt',
  'cargo.toml',
  'go.mod',
  '.gitignore',
]);

function isReadableTextFile(filePath: string): boolean {
  const base = filePath.split('/').pop()?.toLowerCase() || '';
  if (!base) return false;
  if (TEXT_FILENAMES.has(base)) return true;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx < 0) return false;
  return TEXT_EXTENSIONS.has(base.slice(dotIdx));
}

function cleanMatchedUrl(raw: string): string {
  return raw
    .trim()
    .replace(/&amp;/gi, '&')
    .replace(/[),.;:\]}>"'`]+$/g, '');
}

function safeDecodePath(rawPath: string): string {
  return rawPath
    .split('/')
    .filter(Boolean)
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .filter((seg) => seg !== '.' && seg !== '..')
    .join('/');
}

/**
 * Extrai URLs de repositórios/pastas/arquivos públicos do GitHub a partir de um ou mais textos
 * (enunciado HTML, anexos PDF/DOCX, orientações extras, etc.).
 */
export function extractPublicGithubUrls(
  texts: Array<string | null | undefined>,
  maxTargets = 3
): ParsedPublicGithubTarget[] {
  const results: ParsedPublicGithubTarget[] = [];
  const seen = new Set<string>();

  const urlRegex =
    /(?:https?:\/\/)?(?:www\.)?(?:github\.com|raw\.githubusercontent\.com)\/[^\s<>"'`)\]}]+/gi;

  for (const rawText of texts) {
    if (!rawText || typeof rawText !== 'string') continue;
    const matches = rawText.match(urlRegex) || [];

    for (const rawMatch of matches) {
      if (results.length >= maxTargets) return results;
      const cleaned = cleanMatchedUrl(rawMatch);
      const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;

      let parsed: URL;
      try {
        parsed = new URL(withScheme);
      } catch {
        continue;
      }

      const host = parsed.hostname.toLowerCase();
      if (host !== 'github.com' && host !== 'www.github.com' && host !== 'raw.githubusercontent.com') {
        continue;
      }

      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length < 2) continue;

      const owner = segments[0];
      const repo = segments[1].replace(/\.git$/i, '');

      if (!VALID_GH_SEGMENT.test(owner) || !VALID_GH_SEGMENT.test(repo)) continue;
      if (IGNORED_OWNERS.has(owner.toLowerCase())) continue;

      let kind: 'repo' | 'tree' | 'blob' = 'repo';
      let ref: string | undefined;
      let subpath = '';

      if (host === 'raw.githubusercontent.com') {
        if (segments.length < 4) continue;
        kind = 'blob';
        ref = segments[2];
        subpath = safeDecodePath(segments.slice(3).join('/'));
      } else if (segments.length >= 3) {
        const section = segments[2].toLowerCase();
        if (IGNORED_REPO_SECTIONS.has(section)) continue;
        if ((section === 'tree' || section === 'blob') && segments.length >= 4) {
          kind = section;
          ref = segments[3];
          subpath = safeDecodePath(segments.slice(4).join('/'));
        }
      }

      const dedupeKey = `${owner.toLowerCase()}/${repo.toLowerCase()}/${kind}/${ref || ''}/${subpath.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const canonicalUrl =
        kind === 'repo'
          ? `https://github.com/${owner}/${repo}`
          : `https://github.com/${owner}/${repo}/${kind}/${ref}${subpath ? `/${subpath}` : ''}`;

      results.push({
        url: canonicalUrl,
        owner,
        repo,
        kind,
        ref,
        subpath,
      });
    }
  }

  return results;
}

function encodeGithubPath(subpath: string): string {
  if (!subpath) return '';
  return subpath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

interface GithubContentEntry {
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  name: string;
  path: string;
  size?: number;
  download_url?: string | null;
  content?: string;
  encoding?: string;
}

async function fetchGithubJson(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ status: number; data: any }> {
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'DeepFoucus-PUC-Assistant',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

async function fetchGithubRawText(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxChars: number
): Promise<{ text: string; truncated: boolean } | null> {
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      'User-Agent': 'DeepFoucus-PUC-Assistant',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const raw = await res.text();
  if (raw.includes('\u0000')) return null; // arquivo binário
  if (raw.length <= maxChars) return { text: raw, truncated: false };
  return {
    text: `${raw.slice(0, maxChars)}\n[... arquivo truncado por limite de tamanho ...]`,
    truncated: true,
  };
}

function decodeBase64Utf8(b64: string, maxChars: number): { text: string; truncated: boolean } | null {
  try {
    const cleaned = b64.replace(/\s+/g, '');
    const buf = Buffer.from(cleaned, 'base64');
    if (buf.includes(0)) return null; // binário
    const raw = buf.toString('utf8');
    if (raw.length <= maxChars) return { text: raw, truncated: false };
    return {
      text: `${raw.slice(0, maxChars)}\n[... arquivo truncado por limite de tamanho ...]`,
      truncated: true,
    };
  } catch {
    return null;
  }
}

function filePriority(filePath: string): number {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (base.startsWith('readme')) return 0;
  if (base.endsWith('.md') || base.endsWith('.txt')) return 1;
  if (
    base.endsWith('.java') ||
    base.endsWith('.py') ||
    base.endsWith('.c') ||
    base.endsWith('.cpp') ||
    base.endsWith('.h') ||
    base.endsWith('.cs') ||
    base.endsWith('.ts') ||
    base.endsWith('.js')
  ) {
    return 2;
  }
  return 3;
}

export interface FetchPublicRepoOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxFilesPerTarget?: number;
  maxCharsPerFile?: number;
  maxCharsPerTarget?: number;
  maxDepth?: number;
}

async function fetchSinglePublicGithubTarget(
  target: ParsedPublicGithubTarget,
  opts: Required<FetchPublicRepoOptions>
): Promise<PublicRepoContextResult> {
  const { fetchImpl, timeoutMs, maxFilesPerTarget, maxCharsPerFile, maxCharsPerTarget, maxDepth } = opts;

  const buildContentsUrl = (path: string, ref?: string) => {
    const encoded = encodeGithubPath(path);
    const base = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(
      target.repo
    )}/contents${encoded ? `/${encoded}` : ''}`;
    return ref ? `${base}?ref=${encodeURIComponent(ref)}` : base;
  };

  try {
    let ref = target.ref;
    let initial = await fetchGithubJson(buildContentsUrl(target.subpath, ref), fetchImpl, timeoutMs);

    // Fallback: se o ref falhar com 404 (ex.: branch padrão diferente ou URL parcial), tenta sem ref
    if (initial.status === 404 && ref) {
      const retryNoRef = await fetchGithubJson(buildContentsUrl(target.subpath, undefined), fetchImpl, timeoutMs);
      if (retryNoRef.status === 200) {
        initial = retryNoRef;
        ref = undefined;
      }
    }

    if (initial.status === 404) {
      return {
        url: target.url,
        owner: target.owner,
        repo: target.repo,
        ref,
        subpath: target.subpath,
        status: 'error',
        error: 'Repositório ou caminho não encontrado (ou repositório privado).',
        filesList: [],
        files: [],
      };
    }

    if (initial.status === 403) {
      return {
        url: target.url,
        owner: target.owner,
        repo: target.repo,
        ref,
        subpath: target.subpath,
        status: 'error',
        error: 'Limite temporário da API pública do GitHub atingido (HTTP 403).',
        filesList: [],
        files: [],
      };
    }

    if (initial.status !== 200 || !initial.data) {
      return {
        url: target.url,
        owner: target.owner,
        repo: target.repo,
        ref,
        subpath: target.subpath,
        status: 'error',
        error: `Falha ao consultar GitHub (HTTP ${initial.status}).`,
        filesList: [],
        files: [],
      };
    }

    // Caso 1: URL aponta diretamente para um arquivo
    if (!Array.isArray(initial.data) && initial.data.type === 'file') {
      const entry = initial.data as GithubContentEntry;
      let decoded: { text: string; truncated: boolean } | null = null;
      if (entry.content && entry.encoding === 'base64') {
        decoded = decodeBase64Utf8(entry.content, maxCharsPerFile);
      } else if (entry.download_url) {
        decoded = await fetchGithubRawText(entry.download_url, fetchImpl, timeoutMs, maxCharsPerFile);
      }
      const files: PublicRepoFetchedFile[] = decoded
        ? [
            {
              path: entry.path,
              content: decoded.text,
              size: Number(entry.size || decoded.text.length),
              truncated: decoded.truncated,
            },
          ]
        : [];
      return {
        url: target.url,
        owner: target.owner,
        repo: target.repo,
        ref,
        subpath: target.subpath,
        status: 'ok',
        filesList: [entry.path],
        files,
      };
    }

    // Caso 2: URL aponta para pasta ou raiz do repositório -> varredura controlada em largura
    const allPaths: string[] = [];
    const candidateFiles: GithubContentEntry[] = [];
    const queue: Array<{ entries: GithubContentEntry[]; depth: number }> = [
      { entries: Array.isArray(initial.data) ? initial.data : [], depth: 0 },
    ];
    let dirFetches = 0;
    const MAX_DIR_FETCHES = 12;

    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const entry of current.entries) {
        if (!entry || typeof entry.path !== 'string') continue;
        if (entry.type === 'dir') {
          if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
          allPaths.push(`${entry.path}/`);
          if (current.depth < maxDepth && dirFetches < MAX_DIR_FETCHES) {
            dirFetches += 1;
            const sub = await fetchGithubJson(buildContentsUrl(entry.path, ref), fetchImpl, timeoutMs);
            if (sub.status === 200 && Array.isArray(sub.data)) {
              queue.push({ entries: sub.data, depth: current.depth + 1 });
            }
          }
        } else if (entry.type === 'file') {
          allPaths.push(entry.path);
          const size = Number(entry.size || 0);
          if (isReadableTextFile(entry.path) && size <= 80_000) {
            candidateFiles.push(entry);
          }
        }
      }
    }

    // Prioriza READMEs, enunciados e código-fonte
    candidateFiles.sort((a, b) => {
      const pa = filePriority(a.path);
      const pb = filePriority(b.path);
      if (pa !== pb) return pa - pb;
      return a.path.localeCompare(b.path);
    });

    const fetchedFiles: PublicRepoFetchedFile[] = [];
    let usedChars = 0;

    for (const fileEntry of candidateFiles.slice(0, maxFilesPerTarget)) {
      if (usedChars >= maxCharsPerTarget) break;
      const remaining = Math.min(maxCharsPerFile, maxCharsPerTarget - usedChars);
      if (remaining < 200) break;

      let decoded: { text: string; truncated: boolean } | null = null;
      if (fileEntry.download_url) {
        decoded = await fetchGithubRawText(fileEntry.download_url, fetchImpl, timeoutMs, remaining);
      } else {
        const single = await fetchGithubJson(buildContentsUrl(fileEntry.path, ref), fetchImpl, timeoutMs);
        if (single.status === 200 && single.data?.content && single.data?.encoding === 'base64') {
          decoded = decodeBase64Utf8(single.data.content, remaining);
        }
      }

      if (decoded && decoded.text.trim()) {
        fetchedFiles.push({
          path: fileEntry.path,
          content: decoded.text,
          size: Number(fileEntry.size || decoded.text.length),
          truncated: decoded.truncated,
        });
        usedChars += decoded.text.length;
      }
    }

    return {
      url: target.url,
      owner: target.owner,
      repo: target.repo,
      ref,
      subpath: target.subpath,
      status: 'ok',
      filesList: allPaths.slice(0, 80),
      files: fetchedFiles,
    };
  } catch (err) {
    return {
      url: target.url,
      owner: target.owner,
      repo: target.repo,
      ref: target.ref,
      subpath: target.subpath,
      status: 'error',
      error: err instanceof Error ? err.message : 'Erro ao consultar repositório público do GitHub.',
      filesList: [],
      files: [],
    };
  }
}

/**
 * Busca arquivos de repositórios públicos do GitHub referenciados no enunciado/instruções.
 */
export async function fetchPublicGithubContexts(
  texts: Array<string | null | undefined>,
  opts: FetchPublicRepoOptions = {}
): Promise<PublicRepoContextResult[]> {
  const targets = extractPublicGithubUrls(texts, 3);
  if (targets.length === 0) return [];

  const resolvedOpts: Required<FetchPublicRepoOptions> = {
    fetchImpl: opts.fetchImpl ?? fetch,
    timeoutMs: opts.timeoutMs ?? 10_000,
    maxFilesPerTarget: opts.maxFilesPerTarget ?? 16,
    maxCharsPerFile: opts.maxCharsPerFile ?? 4_500,
    maxCharsPerTarget: opts.maxCharsPerTarget ?? 20_000,
    maxDepth: opts.maxDepth ?? 3,
  };

  const results: PublicRepoContextResult[] = [];
  for (const target of targets) {
    const res = await fetchSinglePublicGithubTarget(target, resolvedOpts);
    results.push(res);
  }
  return results;
}
