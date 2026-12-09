import { useMemo, useState } from 'react';
import {
  categorizePucFile,
  FILE_CATEGORIES,
  FILE_CATEGORY_LABEL,
  getFileExtension,
  normalizePucMatch,
  type FileCategoryKey,
  type PucFile,
} from './pucFileUtils';

interface PucFilesTabProps {
  files: PucFile[];
  downloadingKey: string | null;
  formatFileSize: (bytes: number) => string;
  formatDateTime: (iso: string | null) => string;
  onDownload: (path: string, key: string) => void;
}

export function PucFilesTab({
  files,
  downloadingKey,
  formatFileSize,
  formatDateTime,
  onDownload,
}: PucFilesTabProps) {
  const [fileSearch, setFileSearch] = useState('');
  const [fileCategoryFilter, setFileCategoryFilter] = useState<'all' | FileCategoryKey>('all');
  const [fileGroupMode, setFileGroupMode] = useState<'category' | 'folder'>('category');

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
    const q = normalizePucMatch(fileSearch.trim());
    const filtered = categorizedFiles.filter(({ file, category }) => {
      if (fileCategoryFilter !== 'all' && category !== fileCategoryFilter) return false;
      if (!q) return true;
      const hay = normalizePucMatch(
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

  return (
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
                        {formatDateTime(f.updatedAt)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn ghost"
                      disabled={downloadingKey !== null}
                      onClick={() => onDownload(`/api/puc/files/${f.id}/download`, `file-${f.id}`)}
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
  );
}
