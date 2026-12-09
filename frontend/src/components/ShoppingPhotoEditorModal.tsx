import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  toCloudinaryThumbUrl,
  uploadPhotoToCloudinary,
  type CloudinaryPhotoConfig,
} from '../lib/cloudinaryPhoto';

interface PhotoCatalogEntry {
  canonicalKey: string;
  titulo: string;
  imageUrl: string | null;
  thumbUrl: string | null;
  emoji: string;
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
  const targetEntryRef = useRef<PhotoCatalogEntry | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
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

  const handlePickPhoto = (entry: PhotoCatalogEntry) => {
    if (savingKey !== null) return;
    if (!photoConfig.enabled || !photoConfig.cloudName) {
      onNotify('Configure CLOUDINARY_CLOUD_NAME no servidor para atualizar fotos.', 'error');
      return;
    }
    targetEntryRef.current = entry;
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const target = targetEntryRef.current;
    targetEntryRef.current = null;
    if (!file || !target) return;

    setSavingKey(target.canonicalKey);
    try {
      const secureUrl = await uploadPhotoToCloudinary(
        file,
        photoConfig.cloudName,
        photoConfig.uploadPreset
      );
      const saved = await api<{ photo: { imageUrl: string; thumbUrl: string } }>(
        '/shopping/photos',
        {
          method: 'POST',
          body: JSON.stringify({
            titulo: target.titulo,
            imageUrl: secureUrl,
            forcePropagate: true,
          }),
        }
      );

      const nextUrl = saved.photo.imageUrl;
      const nextThumb = saved.photo.thumbUrl || toCloudinaryThumbUrl(nextUrl, 150);
      setItems((prev) =>
        prev.map((entry) =>
          entry.canonicalKey === target.canonicalKey
            ? { ...entry, imageUrl: nextUrl, thumbUrl: nextThumb }
            : entry
        )
      );
      onPhotoUpdated();
      onNotify(`Foto atualizada: ${target.titulo}`);
    } catch (cause) {
      onNotify(
        cause instanceof Error ? cause.message : 'Não foi possível atualizar a foto.',
        'error'
      );
    } finally {
      setSavingKey(null);
    }
  };

  return (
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
                <li key={entry.canonicalKey}>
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
                    <span className="shopping-photo-editor-name">
                      {isSaving ? `Atualizando ${entry.titulo}...` : entry.titulo}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
