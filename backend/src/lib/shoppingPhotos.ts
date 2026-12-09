import type { Db, ObjectId } from 'mongodb';
import type { ShoppingItem } from './shopping';

export interface ShoppingPhotoDoc {
  _id?: ObjectId;
  canonicalKey: string;
  title: string;
  tokens: string[];
  imageUrl: string;
  iconKey?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CloudinaryPhotoConfig {
  enabled: boolean;
  cloudName: string;
  uploadPreset: string;
}

export interface PhotoMatchProfile {
  canonicalKey: string;
  tokens: string[];
}

export interface PhotoMatchResult {
  photo: ShoppingPhotoDoc;
  thumbUrl: string;
  score: number;
}

const PACKAGING_AND_STOPWORDS = new Set([
  'a', 'o', 'as', 'os', 'um', 'uma', 'uns', 'umas',
  'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas',
  'com', 'sem', 'para', 'por', 'e', 'ou',
  'caixa', 'caixinha', 'cx', 'pacote', 'pacotao', 'pct', 'garrafa', 'garrafinha',
  'lata', 'latinha', 'vidro', 'pote', 'potinho', 'rolo', 'rolos', 'fardo', 'saco',
  'saquinho', 'unidade', 'unidades', 'un', 'und', 'unid', 'bandeja', 'bisnaga',
  'refil', 'sache', 'frasco', 'tubo', 'pente', 'cartela', 'embalagem', 'kit',
  'pack', 'display', 'galao', 'pet', 'longa', 'vida', 'tp', 'tetra', 'pak',
]);

const MEASURE_TOKEN_RE = /^\d+(?:[.,]\d+)?(?:kg|g|gr|mg|ml|l|lt|litro|litros|un|und|rolo|rolos|cm|mm|m)?$/;

function singularizePtToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('oes')) return `${token.slice(0, -3)}ao`;
  if (token.endsWith('aes')) return `${token.slice(0, -3)}ao`;
  if (token.endsWith('ais') && token.length > 4) return `${token.slice(0, -3)}al`;
  if (token.endsWith('eis') && token.length > 4) return `${token.slice(0, -3)}el`;
  if (token.endsWith('ns') && token.length > 4) return `${token.slice(0, -1)}m`;
  if (token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

export function extractPhotoMatchProfile(rawName: string): PhotoMatchProfile {
  const normalized = String(rawName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');

  if (!normalized) {
    return { canonicalKey: '', tokens: [] };
  }

  const rawTokens = normalized.split(' ');
  const tokens: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawTokens) {
    if (!raw) continue;
    if (MEASURE_TOKEN_RE.test(raw)) continue;
    if (PACKAGING_AND_STOPWORDS.has(raw)) continue;
    const singular = singularizePtToken(raw);
    if (!singular || PACKAGING_AND_STOPWORDS.has(singular)) continue;
    if (seen.has(singular)) continue;
    seen.add(singular);
    tokens.push(singular);
  }

  return {
    canonicalKey: tokens.join(' '),
    tokens,
  };
}

export function extractCloudinaryCloudName(rawValue: string | undefined): string {
  const raw = String(rawValue || '').trim();
  if (!raw) return '';

  // cloudinary://<api_key>:<api_secret>@<cloud_name> -> extrai apenas cloud_name sem expor credenciais
  const cloudinaryProto = raw.match(/^cloudinary:\/\/[^@]+@([a-z0-9_-]+)/i);
  if (cloudinaryProto?.[1]) return cloudinaryProto[1].trim();

  // https://api.cloudinary.com/v1_1/<cloud_name>/... ou https://res.cloudinary.com/<cloud_name>/...
  const urlMatch = raw.match(/cloudinary\.com\/(?:v1_1\/)?([a-z0-9_-]+)/i);
  if (urlMatch?.[1] && urlMatch[1].toLowerCase() !== 'image') return urlMatch[1].trim();

  // Valor direto como cloud_name (sem espaços ou barras)
  if (/^[a-z0-9_-]{2,80}$/i.test(raw)) return raw;

  return '';
}

export function getCloudinaryPhotoConfig(): CloudinaryPhotoConfig {
  const cloudName =
    extractCloudinaryCloudName(process.env.API_FOTO) ||
    extractCloudinaryCloudName(process.env.CLOUDINARY_CLOUD_NAME) ||
    extractCloudinaryCloudName(process.env.CLOUDINARY_URL);

  const uploadPreset = (process.env.CLOUDINARY_UPLOAD_PRESET || 'estoque_app').trim() || 'estoque_app';

  return {
    enabled: Boolean(cloudName),
    cloudName,
    uploadPreset,
  };
}

export function isValidCloudinaryImageUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 600) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'res.cloudinary.com' || host.endsWith('.cloudinary.com');
  } catch {
    return false;
  }
}

export function toCloudinaryThumbUrl(url: string, size = 150): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  const marker = '/image/upload/';
  const idx = trimmed.indexOf(marker);
  if (idx === -1) return trimmed;
  const after = trimmed.slice(idx + marker.length);
  if (after.startsWith(`w_${size},`)) return trimmed;
  return `${trimmed.slice(0, idx + marker.length)}w_${size},h_${size},c_fill,q_auto,f_auto/${after}`;
}

// Qualificadores que transformam um item base de 1 palavra em outro produto completamente diferente
// Ex.: "leite" != "leite condensado" / "leite em po"; "agua" != "agua sanitaria"; "papel" != "papel higienico"
const DISTINCT_PRODUCT_QUALIFIERS = new Set([
  'condensado', 'po', 'coco', 'soja', 'aveia', 'amendoa', 'fermentado',
  'sanitaria', 'oxigenada', 'tonica', 'coco',
  'higienico', 'toalha', 'aluminio', 'manteiga', 'filme', 'sulfite',
  'trigo', 'mandioca', 'rosca', 'milho', 'aveia', 'arroz',
  'queijo', 'forma', 'alho', 'mel', 'batata',
  'tomate', 'shoyu', 'ingles', 'pimenta', 'barbecue', 'branco', 'madeira',
  'oliva', 'girassol', 'canola', 'gergelim',
  'ralado', 'cremoso', 'fatiado',
  'moida', 'seca', 'sol',
  'instantaneo', 'parafuso', 'penne', 'espaguete', 'lasanha',
]);

export function findBestPhotoMatch(
  itemName: string,
  photos: ShoppingPhotoDoc[]
): PhotoMatchResult | null {
  const itemProfile = extractPhotoMatchProfile(itemName);
  if (!itemProfile.canonicalKey || itemProfile.tokens.length === 0 || photos.length === 0) {
    return null;
  }

  const itemTokenSet = new Set(itemProfile.tokens);
  let best: PhotoMatchResult | null = null;

  for (const photo of photos) {
    const photoProfile =
      photo.tokens && photo.tokens.length > 0 && photo.canonicalKey
        ? { canonicalKey: photo.canonicalKey, tokens: photo.tokens }
        : extractPhotoMatchProfile(photo.title);

    if (!photoProfile.canonicalKey || photoProfile.tokens.length === 0) continue;

    let score = 0;

    // 1) Match exato canônico (ex.: "Creme de Leite" === "Caixa de Creme de Leite")
    if (photoProfile.canonicalKey === itemProfile.canonicalKey) {
      score = 1000 + photoProfile.tokens.length * 20;
    } else if (itemProfile.tokens[0] === photoProfile.tokens[0]) {
      // Para variações (subset), o substantivo principal (primeiro token) precisa coincidir:
      // "Creme de Leite" (creme) != "Leite" (leite), "Molho de Tomate" (molho) != "Tomate" (tomate)
      const photoInItem = photoProfile.tokens.every((t) => itemTokenSet.has(t));
      if (photoInItem) {
        const extraItemTokens = itemProfile.tokens.filter((t) => !photoProfile.tokens.includes(t));
        const hasDistinctQualifier =
          photoProfile.tokens.length === 1 &&
          extraItemTokens.some((t) => DISTINCT_PRODUCT_QUALIFIERS.has(t));
        if (!hasDistinctQualifier) {
          score = 500 + photoProfile.tokens.length * 50 - extraItemTokens.length * 5;
        }
      } else {
        // 3) Todos os tokens do item estão contidos na foto (ex.: item "creme leite" vs foto "creme leite piracanjuba")
        const photoTokenSet = new Set(photoProfile.tokens);
        const itemInPhoto = itemProfile.tokens.every((t) => photoTokenSet.has(t));
        if (itemInPhoto && itemProfile.tokens.length >= 2) {
          score = 350 + itemProfile.tokens.length * 40 - (photoProfile.tokens.length - itemProfile.tokens.length) * 10;
        }
      }
    }

    if (score > 0 && (!best || score > best.score)) {
      best = {
        photo,
        thumbUrl: toCloudinaryThumbUrl(photo.imageUrl, 150),
        score,
      };
    }
  }

  return best;
}

export async function listShoppingPhotos(db: Db): Promise<ShoppingPhotoDoc[]> {
  return db
    .collection<ShoppingPhotoDoc>('shopping_photos')
    .find()
    .sort({ updatedAt: -1 })
    .toArray();
}

export async function matchShoppingPhoto(
  db: Db,
  itemName: string
): Promise<PhotoMatchResult | null> {
  const photos = await listShoppingPhotos(db);
  return findBestPhotoMatch(itemName, photos);
}

export async function upsertShoppingPhoto(
  db: Db,
  params: { titulo: string; imageUrl: string; iconKey?: string | null }
): Promise<{ photo: ShoppingPhotoDoc; thumbUrl: string; propagatedCount: number }> {
  const titulo = params.titulo.trim();
  const profile = extractPhotoMatchProfile(titulo);
  if (!profile.canonicalKey) {
    throw new Error('titulo_invalido');
  }
  if (!isValidCloudinaryImageUrl(params.imageUrl)) {
    throw new Error('image_url_invalida');
  }

  const now = new Date();
  const photosCol = db.collection<ShoppingPhotoDoc>('shopping_photos');
  await photosCol.updateOne(
    { canonicalKey: profile.canonicalKey },
    {
      $set: {
        canonicalKey: profile.canonicalKey,
        title: titulo,
        tokens: profile.tokens,
        imageUrl: params.imageUrl.trim(),
        iconKey: params.iconKey ? String(params.iconKey).trim() : null,
        updatedAt: now,
      },
      $setOnInsert: {
        createdAt: now,
      },
    },
    { upsert: true }
  );

  const saved = (await photosCol.findOne({ canonicalKey: profile.canonicalKey }))!;
  const allPhotos = await listShoppingPhotos(db);

  // Propaga a foto para itens existentes na lista/dispensa que casam com essa referência e não têm foto ainda
  const shoppingCol = db.collection<ShoppingItem>('shopping');
  const itemsWithoutPhoto = await shoppingCol
    .find({ $or: [{ imageUrl: { $exists: false } }, { imageUrl: null }, { imageUrl: '' }] })
    .toArray();

  const bulkOps = [];
  for (const item of itemsWithoutPhoto) {
    const matched = findBestPhotoMatch(item.item, allPhotos);
    if (matched && matched.photo.canonicalKey === saved.canonicalKey) {
      bulkOps.push({
        updateOne: {
          filter: { _id: item._id },
          update: { $set: { imageUrl: saved.imageUrl } },
        },
      });
    }
  }
  if (bulkOps.length > 0) {
    await shoppingCol.bulkWrite(bulkOps);
  }

  return {
    photo: saved,
    thumbUrl: toCloudinaryThumbUrl(saved.imageUrl, 150),
    propagatedCount: bulkOps.length,
  };
}
