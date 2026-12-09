export type PantrySectorKey =
  | 'acabando'
  | 'laticinios'
  | 'carnes'
  | 'hortifruti'
  | 'mercearia'
  | 'bebidas'
  | 'limpeza'
  | 'outros';

export const PANTRY_SECTORS: Array<{ key: PantrySectorKey; label: string }> = [
  { key: 'acabando', label: 'Acabando' },
  { key: 'laticinios', label: 'Laticínios e Ovos' },
  { key: 'carnes', label: 'Carnes e Frios' },
  { key: 'hortifruti', label: 'Hortifrúti' },
  { key: 'mercearia', label: 'Mercearia e Grãos' },
  { key: 'bebidas', label: 'Bebidas' },
  { key: 'limpeza', label: 'Limpeza e Higiene' },
  { key: 'outros', label: 'Outros' },
];

function normalize(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const PHRASE_RULES: Array<[RegExp, PantrySectorKey]> = [
  // Limpeza e Higiene (checado antes para desambiguar pares como água sanitária, óleo corporal, creme dental)
  [/\b(agua sanitaria|vinagre de alcool|oleo corporal|creme dental|pasta de dente|escova de dentes?|escova sanitaria|fio dental|papel higienico|papel toalha|papel aluminio|sabao em po|sabao liquido|sabao de coco|sabao em barra|saco de lixo|pano de chao|esponja de louca|esponja de banho|esponja de aco|cera liquida|cera depilatoria)\b/, 'limpeza'],
  // Laticínios e Ovos
  [/\b(creme de leite|leite integral|leite desnatado|leite semidesnatado|leite em po|pao de queijo|queijo ralado|queijo minas|queijo prato)\b/, 'laticinios'],
  // Mercearia e Grãos (pares específicos)
  [/\b(leite condensado|creme de avela|doce de leite|molho de tomate|molho shoyu|extrato de tomate|polpa de tomate|oleo de soja|oleo de girassol|azeite de oliva|farinha de trigo|farinha de mandioca|farinha de rosca|batata palha|milho verde|milho de pipoca|vinagre de maca|sal refinado|sal grosso|acucar refinado|acucar mascavo|filtro de cafe|saco para freezer|saco de freezer|pano de prato)\b/, 'mercearia'],
  // Bebidas
  [/\b(agua mineral|agua com gas|agua sem gas|suco de uva|suco de laranja|suco em po|cafe em po|cha mate)\b/, 'bebidas'],
  // Hortifrúti
  [/\b(batata inglesa|batata doce)\b/, 'hortifruti'],
  // Carnes e Frios
  [/\b(peito de frango|file de frango|carne moida)\b/, 'carnes'],
];

const WORD_RULES: Array<[RegExp, PantrySectorKey]> = [
  [/\b(detergente|amaciante|desinfetante|alvejante|cloro|sabao|sabonete|shampoo|xampu|condicionador|desodorante|esponja|absorvente|fralda|guardanapo|limpa|lustra|inseticida|alcool|lixo)\b/, 'limpeza'],
  [/\b(leite|queijo|mussarela|mucarela|parmesao|cheddar|requeijao|iogurte|manteiga|margarina|nata|ovo|ovos|ricota|cottage|danone)\b/, 'laticinios'],
  [/\b(carne|bife|picanha|alcatra|patinho|acem|frango|mortadela|presunto|bacon|linguica|salsicha|salame|peixe|atum|sardinha|camarao|peito|file|hamburguer|nuggets|bisteca|costela)\b/, 'carnes'],
  [/\b(banana|maca|tomate|batata|cebola|alho|cenoura|alface|couve|brocolis|pepino|pimentao|abobrinha|abacate|limao|laranja|tangerina|mexerica|uva|morango|melancia|melao|abacaxi|manga|pera|pessego|kiwi|coco|cheiro|salsa|coentro|rucula|espinafre|beterraba|chuchu|inhame|mandioca)\b/, 'hortifruti'],
  [/\b(agua|refrigerante|coca|guarana|suco|cafe|cha|cerveja|vinho|achocolatado|toddy|nescau|energetico|isotonico|kombutcha)\b/, 'bebidas'],
  [/\b(arroz|feijao|macarrao|espaguete|lasanha|farinha|trigo|aveia|granola|cereal|milho|fuba|tapioca|acucar|sal|tempero|pimenta|azeite|azeitona|oleo|vinagre|maionese|ketchup|catchup|mostarda|mel|geleia|biscoito|bolacha|chocolate|bombom|bala|pipoca|amendoim|castanha|pao|torrada|bisnaguinha|bolo|fermento|ervilha|lentilha|grao|molho|extrato)\b/, 'mercearia'],
];

export function classifyPantrySector(itemName: string): PantrySectorKey {
  const norm = normalize(itemName);
  if (!norm) return 'outros';

  for (const [re, sector] of PHRASE_RULES) {
    if (re.test(norm)) return sector;
  }
  for (const [re, sector] of WORD_RULES) {
    if (re.test(norm)) return sector;
  }
  return 'outros';
}

export interface PantrySectorGroup<T> {
  key: PantrySectorKey;
  label: string;
  items: T[];
}

export function groupPantryItems<T>(
  items: T[],
  getName: (item: T) => string,
  getQty: (item: T) => number
): PantrySectorGroup<T>[] {
  const buckets = new Map<PantrySectorKey, T[]>();

  for (const item of items) {
    const qty = getQty(item);
    const key: PantrySectorKey = qty <= 1 ? 'acabando' : classifyPantrySector(getName(item));
    const list = buckets.get(key) || [];
    list.push(item);
    buckets.set(key, list);
  }

  return PANTRY_SECTORS.filter((s) => (buckets.get(s.key)?.length || 0) > 0).map((s) => {
    const list = buckets.get(s.key) || [];
    const sorted = [...list].sort((a, b) => {
      if (s.key === 'acabando') {
        const qa = getQty(a);
        const qb = getQty(b);
        if (qa !== qb) return qa - qb;
      }
      return getName(a).localeCompare(getName(b), 'pt-BR');
    });
    return { key: s.key, label: s.label, items: sorted };
  });
}
