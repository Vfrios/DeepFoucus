import { ChangeEvent, FormEvent, useEffect, useRef, useState } from 'react';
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
  const targetTitleRef = useRef<{ canonicalKey: string | null; titulo: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setNewTitle('');
    setBarcodeTarget(null);
    api<{ items: PhotoCatalogEntry[] }>('/shopping/photos')
      .then((res) => {
        if (active) setItems(Array.isArray(res.items) ? res.items : []);
      })
      .catch(() => {
        if (active) onNotify('Não foi possível carregar as fotos.', 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, onNotify]);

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
      const res = await api<{ eans: string[] }>('/shopping/photos/ean', {
        method: 'PATCH',
        body: JSON.stringify({ canonicalKey: target.canonicalKey, ean }),
      });
      setItems((prev) =>
        prev.map((entry) =>
          entry.canonicalKey === target.canonicalKey ? { ...entry, eans: res.eans } : entry
        )
      );
      onNotify(`Código ${ean} vinculado a "${target.titulo}"`);
    } catch {
      onNotify('Salve uma foto para este item antes de vincular o código de barras.', 'error');
    } finally {
      setSavingKey(null);
    }
  };

  const handleDeletePhoto = async (entry: PhotoCatalogEntry) => {
    if (savingKey !== null || !entry.imageUrl) return;
    if (!window.confirm(`Remover a foto cadastrada de "${entry.titulo}"?`)) return;

    setSavingKey(entry.canonicalKey);
    try {
      await api(`/shopping/photos/${encodeURIComponent(entry.canonicalKey)}`, {
        method: 'DELETE',
      });
      setItems((prev) => prev.filter((item) => item.canonicalKey !== entry.canonicalKey));
      onPhotoUpdated();
      onNotify(`Foto removida: ${entry.titulo}`);
    } catch {
      onNotify('Não foi possível remover a foto.', 'error');
    } finally {
      setSavingKey(null);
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
      onNotify(target.canonicalKey === null ? `Foto cadastrada: ${nextTitle}` : `Foto atualizada: ${nextTitle}`);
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
        aria-label="Editar fotos dos itens"
        onClick={onClose}
      >
        <div className="shopping-barcode-modal shopping-photo-editor-modal" onClick={(e) => e.stopPropagation()}>
          <div className="shopping-barcode-head">
            <h3>Editar fotos</h3>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar editor de fotos">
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
                return (
                  <li key={entry.canonicalKey} className="shopping-photo-editor-item">
                    <button
                      type="button"
                      className={`shopping-photo-editor-row${isSaving ? ' is-saving' : ''}`}
                      disabled={savingKey !== null}
                      onClick={() => handlePickPhoto(entry)}
                    >
                      <span className={`shopping-emoji${entry.thumbUrl ? ' has-photo' : ''}`} aria-hidden="true">
                        {entry.thumbUrl ? (
                          <img src={entry.thumbUrl} alt="" className="shopping-item-thumb" loading="lazy" />
                        ) : (
                          entry.emoji || '📦'
                        )}
                      </span>
                      <span className="shopping-photo-editor-info">
                        <span className="shopping-photo-editor-name">
                          {isSaving ? `Atualizando ${entry.titulo}...` : entry.titulo}
                        </span>
                        <span className="shopping-photo-editor-ean">
                          {entry.eans.length > 0 ? entry.eans.join(' · ') : 'Sem barcode'}
                        </span>
                      </span>
                    </button>
                    {entry.imageUrl && (
                      <>
                        <button
                          type="button"
                          className="shopping-photo-editor-ean-btn"
                          disabled={savingKey !== null}
                          aria-label={`Vincular código de barras em ${entry.titulo}`}
                          title="Vincular código de barras (EAN)"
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
                        <button
                          type="button"
                          className="shopping-photo-editor-del-btn"
                          disabled={savingKey !== null}
                          aria-label={`Excluir foto de ${entry.titulo}`}
                          title="Excluir foto cadastrada"
                          onClick={() => void handleDeletePhoto(entry)}
                        >
                          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M3 6h18" />
                            <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                          </svg>
                        </button>
                      </>
                    )}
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
