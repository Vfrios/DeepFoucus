import type { Db, ObjectId } from 'mongodb';
import { callAI } from './ai';
import { getItemEmoji } from './icons';
import type { ShoppingItem } from './shopping';

export interface ShoppingPhotoDoc {
  _id?: ObjectId;
  canonicalKey: string;
  title: string;
  tokens: string[];
  imageUrl: string;
  ean?: string | null;
  eans?: string[];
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

export interface EanLookupResult {
  found: boolean;
  source: 'memory' | 'openfoodfacts' | 'not_found';
  ean: string;
  titulo: string | null;
  imageUrl: string | null;
  thumbUrl: string | null;
  needsPhoto: boolean;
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

// Qualificadores que transformam um item base de 1 palavra em outro produto completamente diferente
// Calibrado nos 20 pares críticos de supermercado
const DISTINCT_PRODUCT_QUALIFIERS = new Set([
  // Leite / Creme / Laticínios
  'condensado', 'po', 'coco', 'soja', 'aveia', 'amendoa', 'fermentado',
  'dental', 'avela', 'corporal', 'facial', 'capilar', 'pentear', 'hidratante',
  // Água / Limpeza / Papel / Saco / Pano / Esponja / Escova / Cera
  'sanitaria', 'oxigenada', 'tonica', 'mineral',
  'higienico', 'toalha', 'aluminio', 'manteiga', 'filme', 'sulfite',
  'lixo', 'freezer', 'prato', 'chao', 'louca', 'banho', 'aco', 'dente', 'cabelo',
  'liquida', 'liquido', 'depilatoria', 'barra',
  // Farinhas / Pães / Molhos / Óleos / Vinagres / Sal / Açúcar / Suco / Café / Batata / Milho
  'trigo', 'mandioca', 'rosca', 'milho', 'arroz',
  'queijo', 'forma', 'alho', 'mel', 'batata',
  'tomate', 'shoyu', 'ingle', 'pimenta', 'barbecue', 'branco', 'madeira',
  'oliva', 'girassol', 'canola', 'gergelim',
  'maca', 'alcool', 'vinho', 'balsamico',
  'refinado', 'grosso', 'mascavo', 'cristal', 'demerara',
  'uva', 'laranja', 'limao', 'filtro', 'capsula', 'soluvel',
  'inglesa', 'doce', 'palha', 'frita', 'verde', 'pipoca',
  'ralado', 'cremoso', 'fatiado', 'moida', 'seca', 'sol',
  'instantaneo', 'parafuso', 'penne', 'espaguete', 'lasanha',
]);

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

  // Valor direto como cloud_name (sem espaços ou barras; ignora API keys puramente numéricas)
  if (/^\d+$/.test(raw)) return '';
  if (/^[a-z0-9_-]{2,80}$/i.test(raw)) return raw;

  return '';
}

export function getCloudinaryPhotoConfig(): CloudinaryPhotoConfig {
  const cloudName =
    extractCloudinaryCloudName(process.env.CLOUDINARY_CLOUD_NAME) ||
    extractCloudinaryCloudName(process.env.CLOUDINARY_URL) ||
    extractCloudinaryCloudName(process.env.API_FOTO);

  const uploadPreset = (process.env.CLOUDINARY_UPLOAD_PRESET || 'estoque_app').trim() || 'estoque_app';

  return {
    enabled: Boolean(cloudName),
    cloudName,
    uploadPreset,
  };
}

export function isValidProductImageUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 600) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'res.cloudinary.com' ||
      host.endsWith('.cloudinary.com') ||
      host === 'images.openfoodfacts.org' ||
      host.endsWith('.openfoodfacts.org')
    );
  } catch {
    return false;
  }
}

export const isValidCloudinaryImageUrl = isValidProductImageUrl;

export function toCloudinaryThumbUrl(url: string, size = 96): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  const marker = '/image/upload/';
  const idx = trimmed.indexOf(marker);
  if (idx === -1) return trimmed;
  const after = trimmed.slice(idx + marker.length);
  if (after.startsWith(`w_${size},`)) return trimmed;
  return `${trimmed.slice(0, idx + marker.length)}w_${size},h_${size},c_fill,q_auto:eco,f_auto/${after}`;
}

export function normalizeEan(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 14) return '';
  return digits;
}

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
        const extraPhotoTokens = photoProfile.tokens.filter((t) => !itemTokenSet.has(t));
        const hasDistinctExtra = extraPhotoTokens.some((t) => DISTINCT_PRODUCT_QUALIFIERS.has(t));
        if (itemInPhoto && itemProfile.tokens.length >= 2 && !hasDistinctExtra) {
          score = 350 + itemProfile.tokens.length * 40 - extraPhotoTokens.length * 10;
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

export async function lookupProductByEan(
  db: Db,
  rawEan: string,
  fetchImpl: typeof fetch = fetch
): Promise<EanLookupResult> {
  const ean = normalizeEan(rawEan);
  if (!ean) {
    return {
      found: false,
      source: 'not_found',
      ean: '',
      titulo: null,
      imageUrl: null,
      thumbUrl: null,
      needsPhoto: true,
    };
  }

  const photosCol = db.collection<ShoppingPhotoDoc>('shopping_photos');
  const fromMemory = await photosCol.findOne({ $or: [{ ean }, { eans: ean }] });
  if (fromMemory && isValidProductImageUrl(fromMemory.imageUrl)) {
    return {
      found: true,
      source: 'memory',
      ean,
      titulo: fromMemory.title,
      imageUrl: fromMemory.imageUrl,
      thumbUrl: toCloudinaryThumbUrl(fromMemory.imageUrl, 150),
      needsPhoto: false,
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=product_name,product_name_pt,brands,quantity,image_front_small_url,image_front_url,image_url`;
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': 'DeepFocusApp/1.0 (shopping-ean-lookup)' },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (response.ok) {
      const data = (await response.json()) as {
        status?: number;
        product?: {
          product_name_pt?: string;
          product_name?: string;
          brands?: string;
          quantity?: string;
          image_front_small_url?: string;
          image_front_url?: string;
          image_url?: string;
        };
      };

      const p = data.product;
      if (data.status === 1 && p) {
        const baseName = String(p.product_name_pt || p.product_name || '').trim();
        const brand = String(p.brands || '').split(',')[0].trim();
        const qty = String(p.quantity || '').trim();
        const parts = [baseName];
        if (brand && !baseName.toLowerCase().includes(brand.toLowerCase())) parts.push(brand);
        if (qty && !baseName.toLowerCase().includes(qty.toLowerCase())) parts.push(qty);
        const titulo = parts.filter(Boolean).join(' ').trim().slice(0, 180) || null;

        const rawImg = p.image_front_small_url || p.image_front_url || p.image_url || '';
        const hasRealPhoto =
          isValidProductImageUrl(rawImg) &&
          !/invalid|placeholder|no[-_]?image|\/icons\//i.test(rawImg);

        // Se já existe uma foto genérica compatível na memória (ex.: "Leite" para "Leite Itambé 1L"),
        // prioriza a foto já validada e apenas vincula este barcode à lista `eans` (sem duplicar registro)
        if (titulo) {
          const memoryByName = await matchShoppingPhoto(db, titulo);
          if (memoryByName) {
            await photosCol.updateOne(
              { canonicalKey: memoryByName.photo.canonicalKey },
              {
                $set: { ean, updatedAt: new Date() },
                $addToSet: { eans: ean },
              }
            );
            return {
              found: true,
              source: 'memory',
              ean,
              titulo: memoryByName.photo.title,
              imageUrl: memoryByName.photo.imageUrl,
              thumbUrl: memoryByName.thumbUrl,
              needsPhoto: false,
            };
          }
        }

        if (hasRealPhoto && titulo) {
          // Produto inédito COM foto no Open Food Facts -> salva [foto, nome, barcode] no MongoDB
          try {
            const persisted = await upsertShoppingPhoto(db, {
              titulo,
              imageUrl: rawImg,
              ean,
            });
            return {
              found: true,
              source: 'openfoodfacts',
              ean,
              titulo: persisted.photo.title,
              imageUrl: persisted.photo.imageUrl,
              thumbUrl: persisted.thumbUrl,
              needsPhoto: false,
            };
          } catch {
            return {
              found: true,
              source: 'openfoodfacts',
              ean,
              titulo,
              imageUrl: rawImg,
              thumbUrl: rawImg,
              needsPhoto: false,
            };
          }
        }

        if (titulo) {
          return {
            found: true,
            source: 'openfoodfacts',
            ean,
            titulo,
            imageUrl: null,
            thumbUrl: null,
            needsPhoto: true,
          };
        }
      }
    }
  } catch {
    // fallback silencioso se Open Food Facts estiver fora/lento
  }

  return {
    found: false,
    source: 'not_found',
    ean,
    titulo: null,
    imageUrl: null,
    thumbUrl: null,
    needsPhoto: true,
  };
}

export async function upsertShoppingPhoto(
  db: Db,
  params: { titulo: string; imageUrl: string; iconKey?: string | null; ean?: string | null; forcePropagate?: boolean }
): Promise<{ photo: ShoppingPhotoDoc; thumbUrl: string; propagatedCount: number }> {
  const titulo = params.titulo.trim();
  const profile = extractPhotoMatchProfile(titulo);
  if (!profile.canonicalKey) {
    throw new Error('titulo_invalido');
  }
  if (!isValidProductImageUrl(params.imageUrl)) {
    throw new Error('image_url_invalida');
  }

  const cleanEan = normalizeEan(params.ean);
  const now = new Date();
  const photosCol = db.collection<ShoppingPhotoDoc>('shopping_photos');
  const previousDoc = await photosCol.findOne({ canonicalKey: profile.canonicalKey });
  const previousImageUrl = previousDoc?.imageUrl || null;

  const updateDoc: Record<string, unknown> = {
    $set: {
      canonicalKey: profile.canonicalKey,
      title: titulo,
      tokens: profile.tokens,
      imageUrl: params.imageUrl.trim(),
      iconKey: params.iconKey ? String(params.iconKey).trim() : null,
      ...(cleanEan ? { ean: cleanEan } : {}),
      updatedAt: now,
    },
    $setOnInsert: {
      createdAt: now,
    },
  };
  if (cleanEan) {
    updateDoc.$addToSet = { eans: cleanEan };
  }

  await photosCol.updateOne({ canonicalKey: profile.canonicalKey }, updateDoc, { upsert: true });

  const saved = (await photosCol.findOne({ canonicalKey: profile.canonicalKey }))!;
  const allPhotos = await listShoppingPhotos(db);

  // Propaga a foto para itens na lista/dispensa:
  // - modo normal: apenas itens sem foto
  // - forcePropagate (edição pelo owner): também substitui a foto antiga em todos os itens correspondentes
  const shoppingCol = db.collection<ShoppingItem>('shopping');
  const candidateItems = params.forcePropagate
    ? await shoppingCol.find().toArray()
    : await shoppingCol
        .find({ $or: [{ imageUrl: { $exists: false } }, { imageUrl: null }, { imageUrl: '' }] })
        .toArray();

  const bulkOps = [];
  for (const item of candidateItems) {
    const hadPreviousPhoto = Boolean(previousImageUrl && item.imageUrl === previousImageUrl);
    const matched = findBestPhotoMatch(item.item, allPhotos);
    const matchesThisPhoto = Boolean(matched && matched.photo.canonicalKey === saved.canonicalKey);
    if ((hadPreviousPhoto || matchesThisPhoto) && item.imageUrl !== saved.imageUrl) {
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

// ---- Fallback inteligente com IA leve + cache permanente no MongoDB ----

const AI_ICON_MAP: Record<string, string> = {
  bebida: '🥤',
  leite: '🥛',
  laticinio: '🧀',
  carne: '🥩',
  frango: '🍗',
  peixe: '🐟',
  hortifruti: '🥬',
  fruta: '🍎',
  padaria: '🍞',
  grao: '🌾',
  massa: '🍝',
  tempero: '🧂',
  doce: '🍫',
  lanche: '🍪',
  limpeza: '🧴',
  lavanderia: '🧺',
  banheiro: '🧻',
  higiene: '🧼',
  cozinha: '🍽️',
  pet: '🐾',
  outro: '📦',
};

const AI_ICON_KEYS = Object.keys(AI_ICON_MAP);

export async function resolveSmartItemEmoji(db: Db, itemName: string): Promise<string> {
  const local = getItemEmoji(itemName);
  if (local !== '📦') return local;

  const profile = extractPhotoMatchProfile(itemName);
  if (!profile.canonicalKey) return '📦';

  const cacheCol = db.collection<{ canonicalKey: string; iconKey: string; emoji: string; updatedAt: Date }>(
    'shopping_icon_cache'
  );
  const cached = await cacheCol.findOne({ canonicalKey: profile.canonicalKey });
  if (cached?.emoji) return cached.emoji;

  try {
    const raw = await callAI(
      'Classifique o item de supermercado em UMA única chave exata da lista permitida. Responda somente JSON válido no formato {"key":"..."}.',
      `Item: "${itemName}"\nChaves permitidas: [${AI_ICON_KEYS.join(', ')}]`,
      { maxTokens: 32, temperature: 0 }
    );
    const key = String((raw as { key?: unknown })?.key || '').trim().toLowerCase();
    const emoji = AI_ICON_MAP[key] || '📦';
    await cacheCol.updateOne(
      { canonicalKey: profile.canonicalKey },
      { $set: { canonicalKey: profile.canonicalKey, iconKey: key || 'outro', emoji, updatedAt: new Date() } },
      { upsert: true }
    );
    return emoji;
  } catch {
    return '📦';
  }
}
