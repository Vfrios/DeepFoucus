export interface CloudinaryPhotoConfig {
  enabled: boolean;
  cloudName: string;
  uploadPreset: string;
}

export interface MatchedShoppingPhoto {
  titulo: string;
  canonicalKey: string;
  imageUrl: string;
  thumbUrl: string;
  iconKey?: string | null;
}

/**
 * Converte a URL salva do Cloudinary em uma miniatura super leve (w_150,h_150,c_fill,q_auto,f_auto)
 * sem alterar a imagem original nem gastar créditos extras de upload.
 */
export function toCloudinaryThumbUrl(url: string | null | undefined, size = 96): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  const marker = '/image/upload/';
  const idx = trimmed.indexOf(marker);
  if (idx === -1) return trimmed;
  const after = trimmed.slice(idx + marker.length);
  if (after.startsWith(`w_${size},`)) return trimmed;
  return `${trimmed.slice(0, idx + marker.length)}w_${size},h_${size},c_fill,q_auto:eco,f_auto/${after}`;
}

/**
 * Envia a imagem direto do navegador para o Cloudinary usando o upload_preset unsigned (estoque_app).
 */
export async function uploadPhotoToCloudinary(
  file: File,
  cloudName: string,
  uploadPreset: string
): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', uploadPreset);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
    {
      method: 'POST',
      body: formData,
    }
  );

  const data = (await response.json().catch(() => ({}))) as {
    secure_url?: string;
    error?: { message?: string };
  };

  if (!response.ok || !data.secure_url) {
    throw new Error(data.error?.message || 'Falha ao enviar foto para o Cloudinary.');
  }

  return data.secure_url;
}
