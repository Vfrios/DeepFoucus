import { ChangeEvent, FormEvent, TouchEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import {
  toCloudinaryThumbUrl,
  uploadPhotoToCloudinary,
  type CloudinaryPhotoConfig,
} from '../lib/cloudinaryPhoto';
import { ShoppingBarcodeModal } from './ShoppingBarcodeModal';

interface PhotoCatalogEntry {
  canonicalKey: string;
  titulo: string;
  imageUrl: string | null;
  thumbUrl: string | null;
  emoji: string;
  eans: string[];
}

interface ShoppingPhotoEditorModalProps {
  open: boolean;
  photoConfig: CloudinaryPhotoConfig;
  onClose: () => void;
  onPhotoUpdated: () => void;
  onNotify: (message: string, tone?: 'success' | 'error') => void;
}

const SWIPE_DELETE_THRESHOLD = 92;
const SWIPE_MAX_OFFSET = 132;

export function ShoppingPhotoEditorModal({
  open,
  photoConfig,
  onClose,
  onPhotoUpdated,
  onNotify,
}: ShoppingPhotoEditorModalProps) {
  const [items, setItems] = useState<PhotoCatalogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [barcodeTarget, setBarcodeTarget] = useState<PhotoCatalogEntry | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [swipeKey, setSwipeKey] = useState<string | null>(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const swipeStartRef = useRef<{ x: number; y: number; locked: 'x' | 'y' | null } | null>(null);
  const targetTitleRef = useRef<{ canonicalKey: string | null; titulo: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  useEffect(() => {
    if (!open) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    let active = true;
    setLoading(true);
    setNewTitle('');
    setBarcodeTarget(null);
    setEditingKey(null);
    setEditingDraft('');
    setSwipeKey(null);
    setSwipeOffset(0);
    api<{ items: PhotoCatalogEntry[] }>('/shopping/photos')
      .then((res) => {
        if (active) setItems(Array.isArray(res.items) ? res.items : []);
      })
      .catch(() => {
        if (active) onNotifyRef.current('Não foi possível carregar os itens.', 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [open]);

  if (!open) return null;

  const ensureCloudinaryReady = () => {
    if (!photoConfig.enabled || !photoConfig.cloudName) {
      onNotify('Configure CLOUDINARY_CLOUD_NAME no servidor para salvar fotos.', 'error');
      return false;
    }
    return true;
  };

  const handlePickPhoto = (entry: PhotoCatalogEntry) => {
    if (savingKey !== null || !ensureCloudinaryReady()) return;
    targetTitleRef.current = { canonicalKey: entry.canonicalKey, titulo: entry.titulo };
    fileInputRef.current?.click();
  };

  const handleAddNewSubmit = (event: FormEvent) => {
    event.preventDefault();
    const clean = newTitle.trim();
    if (!clean || savingKey !== null || !ensureCloudinaryReady()) return;
    targetTitleRef.current = { canonicalKey: null, titulo: clean };
    fileInputRef.current?.click();
  };

  const handleLinkBarcode = async (ean: string) => {
    const target = barcodeTarget;
    setBarcodeTarget(null);
    if (!target) return;

    setSavingKey(target.canonicalKey);
    try {
      const res = await api<{ canonicalKey: string; eans: string[] }>('/shopping/photos/ean', {
        method: 'PATCH',
        body: JSON.stringify({
          canonicalKey: target.canonicalKey,
          titulo: target.titulo,
          ean,
        }),
      });
      setItems((prev) =>
        prev.map((entry) =>
          entry.canonicalKey === target.canonicalKey
            ? { ...entry, canonicalKey: res.canonicalKey || entry.canonicalKey, eans: res.eans }
            : entry
        )
      );
      onNotify(`Código ${ean} vinculado a "${target.titulo}"`);
    } catch {
      onNotify('Não foi possível vincular o código de barras.', 'error');
    } finally {
      setSavingKey(null);
    }
  };

  const startRename = (entry: PhotoCatalogEntry) => {
    if (savingKey !== null) return;
    setEditingKey(entry.canonicalKey);
    setEditingDraft(entry.titulo);
  };

  const commitRename = async (entry: PhotoCatalogEntry) => {
    const nextTitle = editingDraft.trim();
    setEditingKey(null);
    setEditingDraft('');
    if (!nextTitle || nextTitle === entry.titulo) return;

    setSavingKey(entry.canonicalKey);
    try {
      const res = await api<{ canonicalKey: string; titulo: string; emoji: string }>(
        '/shopping/photos/rename',
        {
          method: 'PATCH',
          body: JSON.stringify({
            oldCanonicalKey: entry.canonicalKey,
            oldTitle: entry.titulo,
            newTitle: nextTitle,
          }),
        }
      );
      setItems((prev) =>
        prev
          .map((item) =>
            item.canonicalKey === entry.canonicalKey
              ? { ...item, canonicalKey: res.canonicalKey, titulo: res.titulo, emoji: res.emoji }
              : item
          )
          .sort((a, b) => a.titulo.localeCompare(b.titulo, 'pt-BR'))
      );
      onPhotoUpdated();
      onNotify(`Item renomeado para "${res.titulo}"`);
    } catch {
      onNotify('Não foi possível renomear o item.', 'error');
    } finally {
      setSavingKey(null);
    }
  };

  const handleDeleteEntry = (entry: PhotoCatalogEntry) => {
    if (savingKey !== null) return;
    if (!window.confirm(`Excluir "${entry.titulo}"?`)) return;

    // Exclusão otimista imediata em segundo plano (sem recarregar a lista)
    const snapshot = items;
    setItems((prev) => prev.filter((item) => item.canonicalKey !== entry.canonicalKey));

    void api(
      `/shopping/photos/${encodeURIComponent(entry.canonicalKey)}?titulo=${encodeURIComponent(entry.titulo)}`,
      { method: 'DELETE' }
    )
      .then(() => {
        onPhotoUpdated();
      })
      .catch(() => {
        setItems(snapshot);
        onNotifyRef.current('Não foi possível excluir o item.', 'error');
      });
  };

  const handleTouchStart = (entry: PhotoCatalogEntry, event: TouchEvent<HTMLDivElement>) => {
    if (savingKey !== null || editingKey === entry.canonicalKey) return;
    const touch = event.touches[0];
    if (!touch) return;
    swipeStartRef.current = { x: touch.clientX, y: touch.clientY, locked: null };
    setSwipeKey(entry.canonicalKey);
    setSwipeOffset(0);
  };

  const handleTouchMove = (entry: PhotoCatalogEntry, event: TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    if (!start || swipeKey !== entry.canonicalKey) return;
    const touch = event.touches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;

    if (!start.locked) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        start.locked = 'x';
      } else if (Math.abs(dy) > 10) {
        start.locked = 'y';
      }
    }

    if (start.locked === 'x') {
      const clamped = Math.max(0, Math.min(SWIPE_MAX_OFFSET, dx));
      setSwipeOffset(clamped);
    }
  };

  const handleTouchEnd = (entry: PhotoCatalogEntry) => {
    const shouldDelete = swipeKey === entry.canonicalKey && swipeOffset >= SWIPE_DELETE_THRESHOLD;
    swipeStartRef.current = null;
    setSwipeKey(null);
    setSwipeOffset(0);
    if (shouldDelete) {
      void handleDeleteEntry(entry);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const target = targetTitleRef.current;
    targetTitleRef.current = null;
    if (!file || !target) return;

    const activeKey = target.canonicalKey ?? '__new__';
    setSavingKey(activeKey);
    try {
      const secureUrl = await uploadPhotoToCloudinary(
        file,
        photoConfig.cloudName,
        photoConfig.uploadPreset
      );
      const saved = await api<{
        photo: { canonicalKey: string; titulo: string; imageUrl: string; thumbUrl: string };
      }>('/shopping/photos', {
        method: 'POST',
        body: JSON.stringify({
          titulo: target.titulo,
          imageUrl: secureUrl,
          forcePropagate: true,
        }),
      });

      const nextUrl = saved.photo.imageUrl;
      const nextThumb = saved.photo.thumbUrl || toCloudinaryThumbUrl(nextUrl, 150);
      const nextKey = saved.photo.canonicalKey;
      const nextTitle = saved.photo.titulo;

      setItems((prev) => {
        const exists = prev.some(
          (e) => e.canonicalKey === nextKey || (target.canonicalKey && e.canonicalKey === target.canonicalKey)
        );
        const updated = exists
          ? prev.map((entry) =>
              entry.canonicalKey === nextKey || (target.canonicalKey && entry.canonicalKey === target.canonicalKey)
                ? { ...entry, canonicalKey: nextKey, titulo: nextTitle, imageUrl: nextUrl, thumbUrl: nextThumb }
                : entry
            )
          : [
              ...prev,
              {
                canonicalKey: nextKey,
                titulo: nextTitle,
                imageUrl: nextUrl,
                thumbUrl: nextThumb,
                emoji: '📦',
                eans: [],
              },
            ];
        return updated.sort((a, b) => a.titulo.localeCompare(b.titulo, 'pt-BR'));
      });

      if (target.canonicalKey === null) {
        setNewTitle('');
      }
      onPhotoUpdated();
      onNotify(target.canonicalKey === null ? `Item cadastrado: ${nextTitle}` : `Foto atualizada: ${nextTitle}`);
    } catch (cause) {
      onNotify(
        cause instanceof Error ? cause.message : 'Não foi possível salvar a foto.',
        'error'
      );
    } finally {
      setSavingKey(null);
    }
  };

  return createPortal(
    <>
      <div
        className="shopping-barcode-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Editar itens"
        onClick={onClose}
      >
        <div className="shopping-barcode-modal shopping-photo-editor-modal" onClick={(e) => e.stopPropagation()}>
          <div className="shopping-barcode-head">
            <h3>Editar itens</h3>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar editor de itens">
              ✕
            </button>
          </div>

          <form className="shopping-barcode-manual" onSubmit={handleAddNewSubmit}>
            <input
              type="text"
              placeholder="Novo item (ex.: Creme de Leite)..."
              value={newTitle}
              maxLength={120}
              onChange={(e) => setNewTitle(e.target.value)}
              disabled={savingKey !== null}
            />
            <button
              type="submit"
              className="btn"
              disabled={savingKey !== null || !newTitle.trim()}
            >
              {savingKey === '__new__' ? 'Salvando...' : '+ Foto'}
            </button>
          </form>

          <p className="shopping-editor-tip">Toque na foto ou no nome para editar · Arraste → para excluir</p>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="shopping-photo-file-input"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => void handleFileChange(event)}
          />

          {loading ? (
            <p className="shopping-barcode-hint">Carregando itens...</p>
          ) : items.length === 0 ? (
            <p className="shopping-barcode-hint">Nenhum item cadastrado ainda.</p>
          ) : (
            <ul className="shopping-photo-editor-list">
              {items.map((entry) => {
                const isSaving = savingKey === entry.canonicalKey;
                const isEditing = editingKey === entry.canonicalKey;
                const offset = swipeKey === entry.canonicalKey ? swipeOffset : 0;
                const readyToDelete = offset >= SWIPE_DELETE_THRESHOLD;
                return (
                  <li key={entry.canonicalKey} className="shopping-photo-editor-swipe-wrap">
                    <div
                      className={`shopping-photo-editor-swipe-bg${readyToDelete ? ' is-armed' : ''}`}
                      aria-hidden="true"
                    >
                      <span>{readyToDelete ? 'Solte para excluir' : 'Excluir'}</span>
                    </div>
                    <div
                      className={`shopping-photo-editor-card${isSaving ? ' is-saving' : ''}`}
                      style={offset > 0 ? { transform: `translateX(${offset}px)`, transition: 'none' } : undefined}
                      onTouchStart={(e) => handleTouchStart(entry, e)}
                      onTouchMove={(e) => handleTouchMove(entry, e)}
                      onTouchEnd={() => handleTouchEnd(entry)}
                      onTouchCancel={() => handleTouchEnd(entry)}
                    >
                      <button
                        type="button"
                        className="shopping-photo-editor-avatar-btn"
                        disabled={savingKey !== null}
                        aria-label={`Alterar foto de ${entry.titulo}`}
                        title="Alterar foto"
                        onClick={() => handlePickPhoto(entry)}
                      >
                        <span className={`shopping-emoji${entry.thumbUrl ? ' has-photo' : ''}`} aria-hidden="true">
                          {entry.thumbUrl ? (
                            <img src={entry.thumbUrl} alt="" className="shopping-item-thumb" loading="lazy" />
                          ) : (
                            entry.emoji || '📦'
                          )}
                        </span>
                      </button>

                      <div className="shopping-photo-editor-info">
                        {isEditing ? (
                          <input
                            type="text"
                            className="shopping-photo-editor-name-input"
                            value={editingDraft}
                            maxLength={120}
                            autoFocus
                            onChange={(e) => setEditingDraft(e.target.value)}
                            onBlur={() => void commitRename(entry)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void commitRename(entry);
                              } else if (e.key === 'Escape') {
                                setEditingKey(null);
                                setEditingDraft('');
                              }
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="shopping-photo-editor-name-btn"
                            disabled={savingKey !== null}
                            title="Toque para renomear"
                            onClick={() => startRename(entry)}
                          >
                            {isSaving ? `Salvando ${entry.titulo}...` : entry.titulo}
                          </button>
                        )}
                        <span className="shopping-photo-editor-ean">
                          {entry.eans.length > 0 ? entry.eans.join(' · ') : 'Sem barcode'}
                        </span>
                      </div>

                      <button
                        type="button"
                        className="shopping-photo-editor-ean-btn"
                        disabled={savingKey !== null}
                        aria-label={`Adicionar código de barras em ${entry.titulo}`}
                        title="Adicionar código de barras (EAN)"
                        onClick={() => setBarcodeTarget(entry)}
                      >
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M3 7V5a2 2 0 0 1 2-2h2" />
                          <path d="M17 3h2a2 2 0 0 1 2 2v2" />
                          <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
                          <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
                          <path d="M7 8v8" />
                          <path d="M11 8v8" />
                          <path d="M14 8v8" />
                          <path d="M17 8v8" />
                        </svg>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <ShoppingBarcodeModal
        open={barcodeTarget !== null}
        onClose={() => setBarcodeTarget(null)}
        onDetected={(ean) => void handleLinkBarcode(ean)}
      />
    </>,
    document.body
  );
}
