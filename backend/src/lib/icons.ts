import emoji = require('emoji-dictionary');

// Frases compostas têm prioridade (ordenadas por tamanho decrescente na busca por substring)
const customPhrases: Array<[string, string]> = ([
  ['creme de leite', '🥛'],
  ['creme de avela', '🍫'],
  ['creme dental', '🪥'],
  ['leite condensado', '🥫'],
  ['leite em po', '🥛'],
  ['leite integral', '🥛'],
  ['farinha de trigo', '🌾'],
  ['farinha de mandioca', '🌾'],
  ['farinha de rosca', '🍞'],
  ['papel higienico', '🧻'],
  ['papel toalha', '🧻'],
  ['papel aluminio', '🍽️'],
  ['agua mineral', '💧'],
  ['agua com gas', '💧'],
  ['agua sem gas', '💧'],
  ['agua sanitaria', '🧴'],
  ['molho de tomate', '🍅'],
  ['molho shoyu', '🥢'],
  ['extrato de tomate', '🍅'],
  ['polpa de tomate', '🍅'],
  ['azeite de oliva', '🫒'],
  ['oleo de soja', '🌻'],
  ['oleo de girassol', '🌻'],
  ['oleo corporal', '🧴'],
  ['pao de forma', '🍞'],
  ['pao de queijo', '🧀'],
  ['pao frances', '🥖'],
  ['filtro de cafe', '📄'],
  ['cafe em po', '☕'],
  ['sabao em po', '🧺'],
  ['sabao liquido', '🧴'],
  ['sabao de coco', '🧼'],
  ['sabao em barra', '🧼'],
  ['pasta de dente', '🪥'],
  ['escova de dentes', '🪥'],
  ['escova de dente', '🪥'],
  ['escova sanitaria', '🧹'],
  ['fio dental', '🪥'],
  ['peito de frango', '🍗'],
  ['file de frango', '🍗'],
  ['carne moida', '🥩'],
  ['queijo ralado', '🧀'],
  ['queijo minas', '🧀'],
  ['queijo prato', '🧀'],
  ['suco em po', '🥤'],
  ['suco de uva', '🍇'],
  ['suco de laranja', '🧃'],
  ['sal refinado', '🧂'],
  ['sal grosso', '🧂'],
  ['acucar refinado', '🧂'],
  ['acucar mascavo', '🍯'],
  ['cha mate', '🍵'],
  ['achocolatado', '🍫'],
  ['biscoito recheado', '🍪'],
  ['bolacha agua e sal', '🍘'],
  ['batata palha', '🍟'],
  ['batata inglesa', '🥔'],
  ['milho verde', '🌽'],
  ['milho de pipoca', '🍿'],
  ['vinagre de maca', '🍎'],
  ['vinagre de alcool', '🧴'],
  ['cera liquida', '🧹'],
  ['cera depilatoria', '🧴'],
  ['pano de prato', '🍽️'],
  ['pano de chao', '🧹'],
  ['esponja de louca', '🧽'],
  ['esponja de banho', '🧼'],
  ['esponja de aco', '🧽'],
  ['saco de lixo', '🗑️'],
  ['saco para freezer', '🧊'],
  ['saco de freezer', '🧊'],
  ['ervilha', '🫛'],
  ['feijao carioca', '🫘'],
  ['feijao preto', '🫘'],
  ['arroz integral', '🍚'],
  ['arroz parboilizado', '🍚'],
  ['macarrao instantaneo', '🍜'],
] as Array<[string, string]>).sort((a, b) => b[0].length - a[0].length);

const customEmojis: Record<string, string> = {
  'papel higienico': '🧻',
  arroz: '🍚',
  feijao: '🫘',
  carne: '🥩',
  bife: '🥩',
  picanha: '🥩',
  alcatra: '🥩',
  patinho: '🥩',
  acem: '🥩',
  frango: '🍗',
  mortadela: '🥓',
  presunto: '🥓',
  bacon: '🥓',
  linguica: '🌭',
  salsicha: '🌭',
  salame: '🥓',
  peito: '🍗',
  peixe: '🐟',
  atum: '🐟',
  sardinha: '🐟',
  camarao: '🦐',
  sabao: '🧼',
  sabonete: '🧼',
  detergente: '🧴',
  amaciante: '🧴',
  desinfetante: '🧴',
  shampoo: '🧴',
  xampu: '🧴',
  condicionador: '🧴',
  desodorante: '🧴',
  esponja: '🧽',
  alvejante: '🧴',
  cloro: '🧴',
  maca: '🍎',
  leite: '🥛',
  iogurte: '🥛',
  requeijao: '🧀',
  manteiga: '🧈',
  margarina: '🧈',
  nata: '🥛',
  pao: '🍞',
  torrada: '🍞',
  bisnaguinha: '🍞',
  bolo: '🍰',
  ovo: '🥚',
  queijo: '🧀',
  mussarela: '🧀',
  mucarela: '🧀',
  parmesao: '🧀',
  cheddar: '🧀',
  banana: '🍌',
  tomate: '🍅',
  batata: '🥔',
  cebola: '🧅',
  alho: '🧄',
  cenoura: '🥕',
  alface: '🥬',
  couve: '🥬',
  brocolis: '🥦',
  pepino: '🥒',
  pimentao: '🫑',
  abobrinha: '🥒',
  abacate: '🥑',
  limao: '🍋',
  laranja: '🍊',
  tangerina: '🍊',
  mexerica: '🍊',
  uva: '🍇',
  morango: '🍓',
  melancia: '🍉',
  melao: '🍈',
  abacaxi: '🍍',
  manga: '🥭',
  pera: '🍐',
  pessego: '🍑',
  kiwi: '🥝',
  coco: '🥥',
  agua: '💧',
  refrigerante: '🥤',
  coca: '🥤',
  guarana: '🥤',
  suco: '🧃',
  cafe: '☕',
  cha: '🍵',
  cerveja: '🍺',
  vinho: '🍷',
  macarrao: '🍝',
  espaguete: '🍝',
  lasanha: '🍝',
  farinha: '🌾',
  trigo: '🌾',
  aveia: '🌾',
  granola: '🥣',
  cereal: '🥣',
  milho: '🌽',
  fuba: '🌽',
  tapioca: '🫓',
  acucar: '🧂',
  sal: '🧂',
  tempero: '🧂',
  pimenta: '🌶️',
  azeite: '🫒',
  azeitona: '🫒',
  oleo: '🌻',
  vinagre: '🍾',
  maionese: '🫙',
  ketchup: '🍅',
  catchup: '🍅',
  mostarda: '🌭',
  mel: '🍯',
  geleia: '🍓',
  biscoito: '🍪',
  bolacha: '🍪',
  chocolate: '🍫',
  bombom: '🍬',
  bala: '🍬',
  sorvete: '🍨',
  pipoca: '🍿',
  amendoim: '🥜',
  castanha: '🥜',
  pizza: '🍕',
  hamburguer: '🍔',
  guardanapo: '🧻',
  absorvente: '🩹',
  fralda: '👶',
  pilha: '🔋',
  lampada: '💡',
  fosforo: '🔥',
  vela: '🕯️',
};

const STOP_WORDS = new Set([
  'a', 'o', 'as', 'os', 'um', 'uma', 'uns', 'umas',
  'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas',
  'com', 'sem', 'para', 'por', 'e', 'ou',
  'bh', 'especial', 'tradicional', 'integral', 'desnatado', 'semidesnatado',
  'zero', 'light', 'diet', 'extra', 'tipo', 'grande', 'pequeno', 'medio',
  'caixa', 'caixinha', 'pacote', 'pct', 'garrafa', 'lata', 'vidro', 'pote',
  'rolo', 'rolos', 'fardo', 'saco', 'unidade', 'unidades', 'un', 'und',
  'kg', 'g', 'gr', 'ml', 'l', 'lt',
]);

const dictionaryNames = new Set(emoji.names);
const REGIONAL_INDICATOR_RE = /[\u{1F1E6}-\u{1F1FF}]/u;

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function wordVariants(word: string): string[] {
  const variants = new Set<string>();

  if (word.endsWith('oes')) variants.add(`${word.slice(0, -3)}ao`);
  if (word.endsWith('aes')) variants.add(`${word.slice(0, -3)}ao`);
  if (word.endsWith('ais')) variants.add(`${word.slice(0, -3)}al`);
  if (word.endsWith('ns')) variants.add(`${word.slice(0, -1)}m`);
  if (word.endsWith('es')) variants.add(word.slice(0, -2));
  if (word.endsWith('s')) variants.add(word.slice(0, -1));

  if (word.endsWith('ao')) variants.add(`${word.slice(0, -2)}oes`);
  else if (word.endsWith('m')) variants.add(`${word.slice(0, -1)}ns`);
  else if (!word.endsWith('s')) variants.add(`${word}s`);

  return [...variants].filter(Boolean);
}

function isSafeDictionaryEmoji(name: string, unicode: string | undefined): unicode is string {
  if (!unicode) return false;
  if (name.startsWith('flag_') || name.length <= 2) return false;
  if (REGIONAL_INDICATOR_RE.test(unicode)) return false;
  return true;
}

function lookupWord(word: string): string | undefined {
  if (!word || word.length <= 2 || STOP_WORDS.has(word) || /^\d+$/.test(word)) return undefined;
  const dictionaryName = word.replace(/\s+/g, '_');
  if (!dictionaryNames.has(dictionaryName)) return undefined;
  const unicode = emoji.getUnicode(dictionaryName);
  return isSafeDictionaryEmoji(dictionaryName, unicode) ? unicode : undefined;
}

function lookupItemWord(word: string): string | undefined {
  if (!word || STOP_WORDS.has(word) || /^\d+[a-z]*$/.test(word)) return undefined;
  return customEmojis[word] || lookupWord(word);
}

export function getItemEmoji(itemName: string): string {
  const normalized = normalize(itemName);
  if (!normalized) return '📦';

  const exactMatch = lookupItemWord(normalized);
  if (exactMatch) return exactMatch;

  for (const variant of wordVariants(normalized)) {
    const match = lookupItemWord(variant);
    if (match) return match;
  }

  // Match por frase composta como substring (ex.: "papel higienico carinho 12 rolos", "creme de leite bh 200g")
  const padded = ` ${normalized} `;
  for (const [phrase, icon] of customPhrases) {
    if (padded.includes(` ${phrase} `)) return icon;
  }

  const words = normalized.split(' ').filter((w) => w && !STOP_WORDS.has(w) && !/^\d+[a-z]*$/.test(w));

  // Primeiro tenta bigrams consecutivos (ex.: "papel higienicos" -> "papel higienico")
  for (let i = 0; i < words.length - 1; i += 1) {
    const pair = `${words[i]} ${words[i + 1]}`;
    const direct = customEmojis[pair];
    if (direct) return direct;
    for (const v2 of wordVariants(words[i + 1])) {
      const pairVar = `${words[i]} ${v2}`;
      if (customEmojis[pairVar]) return customEmojis[pairVar];
    }
  }

  // Depois tenta palavra por palavra na ordem natural (palavra principal geralmente vem primeiro em PT-BR)
  for (const word of words) {
    const match = lookupItemWord(word);
    if (match) return match;
    for (const variant of wordVariants(word)) {
      const variantMatch = lookupItemWord(variant);
      if (variantMatch) return variantMatch;
    }
  }

  return '📦';
}
