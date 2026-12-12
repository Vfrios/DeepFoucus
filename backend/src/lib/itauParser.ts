export interface ParsedItauMessage {
  valor: number | null;
  estabelecimento: string;
  ultimosDigitos?: string;
  cartaoTexto?: string;
  parcelas: number;
  valorEhParcela: boolean;
  data: Date;
  tipo: 'credito' | 'debito' | 'pix' | 'desconhecido';
}

function money(value: number): number {
  return Number(value.toFixed(2));
}

export function parseBrazilianCurrency(raw: string): number | null {
  const cleaned = raw
    .replace(/R[\$S]/gi, '')
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, '');
  }

  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount > 0 ? money(amount) : null;
}

function extractDateFromText(text: string, fallbackNow: Date): Date {
  // Suporta dd/mm/yyyy ou dd/mm seguido de "as/às 23h40" ou "23:40"
  const dateMatch = /\b(\d{2})\/(\d{2})(?:\/(\d{2,4}))?(?:\s*(?:as|às|a|em|-)?\s*(\d{2})[:h](\d{2}))?\b/i.exec(text);
  if (!dateMatch) return fallbackNow;

  const day = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const rawYear = dateMatch[3];
  const fallbackYear = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric' }).format(fallbackNow)
  );
  const year = rawYear
    ? (rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear))
    : fallbackYear;

  const fallbackTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(fallbackNow);
  const [fbHour, fbMin] = fallbackTime.split(':').map(Number);

  const hour = dateMatch[4] ? Number(dateMatch[4]) : fbHour;
  const minute = dateMatch[5] ? Number(dateMatch[5]) : fbMin;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return fallbackNow;
  }

  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03:00`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? fallbackNow : parsed;
}

function cleanEstablishment(raw: string): string {
  return raw
    .replace(/^[\s\-–—:,.;]+/, '')
    .replace(/[\s\-–—:,.;]+$/, '')
    .replace(/\s+(?:em\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?.*|no\s+dia\s+\d{1,2}\/\d{1,2}.*|as\s+\d{2}[:h]\d{2}.*|às\s+\d{2}[:h]\d{2}.*)$/i, '')
    .replace(/\s*\(?(?:cart[aã]o\s+)?final\s*:?\s*\d{4}\)?/gi, '')
    .replace(/\s+em\s+\d{1,2}x(?:\s+de\s+R[\$S]\s*[\d.,]+)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export function parseItauMessage(rawText: string, now = new Date()): ParsedItauMessage {
  const text = rawText.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();

  // 1. Tipo
  const lower = text.toLocaleLowerCase('pt-BR');
  let tipo: ParsedItauMessage['tipo'] = 'desconhecido';
  if (/\bpix\b/.test(lower)) tipo = 'pix';
  else if (/\bd[eé]bito\b/.test(lower)) tipo = 'debito';
  else if (/cart[aã]o|cr[eé]dito|final\s*:?\s*\d{4}|itau|itaú/.test(lower)) tipo = 'credito';

  // 2. Nome do cartão e últimos 4 dígitos
  const cardWithNameMatch = /aprovada\s+no\s+(.+?)\s+final\s*:?\s*(\d{4})\b/i.exec(text);
  const cardMatch = /(?:final\s*:?\s*|[*•]{2,}\s*|cart[aã]o\s+(?:final\s+)?)(?:n[°º]?\s*)?(\d{4})\b/i.exec(text);
  const ultimosDigitos = cardWithNameMatch?.[2] ?? cardMatch?.[1];
  const cartaoTexto = cardWithNameMatch?.[1]?.replace(/^seu\s+cart[aã]o\s*/i, '').trim() || undefined;

  // 3. Parcelas e Valor (suporta R$ e RS)
  let parcelas = 1;
  let valorEhParcela = false;
  let valor: number | null = null;

  const parcelWithAmountMatch = /\b(?:em\s+)?(\d{1,2})\s*x\s+de\s+R[\$S]\s*([\d.,]+)/i.exec(text);
  const totalAmountMatch = /\bR[\$S]\s*([\d.,]+)/i.exec(text);

  if (parcelWithAmountMatch) {
    const n = Number(parcelWithAmountMatch[1]);
    if (n >= 2 && n <= 48) parcelas = n;
    const totalCandidate = totalAmountMatch ? parseBrazilianCurrency(totalAmountMatch[1]) : null;
    const parcelCandidate = parseBrazilianCurrency(parcelWithAmountMatch[2]);

    if (
      totalCandidate &&
      parcelCandidate &&
      totalAmountMatch &&
      totalAmountMatch.index < parcelWithAmountMatch.index &&
      Math.abs(totalCandidate - parcelCandidate) > 0.05
    ) {
      valor = totalCandidate;
      valorEhParcela = false;
    } else if (parcelCandidate) {
      valor = parcelCandidate;
      valorEhParcela = true;
    }
  } else {
    const parcelOnlyMatch = /\b(?:em\s+)?(\d{1,2})\s*(?:x\b|parcelas?\b)/i.exec(text);
    if (parcelOnlyMatch) {
      const n = Number(parcelOnlyMatch[1]);
      if (n >= 2 && n <= 48) parcelas = n;
    }
    if (totalAmountMatch) {
      valor = parseBrazilianCurrency(totalAmountMatch[1]);
    }
  }

  // 4. Data
  const data = extractDateFromText(text, now);

  // 5. Estabelecimento
  let estabelecimento = '';
  const patterns: RegExp[] = [
    // Formato SMS Itaú real: "... final 7780 - PORTO RICO ESTACIONA - RS 36,00 em 04/04/2026 as 23h40."
    /final\s*:?\s*\d{4}\s*[-–—]\s*(.+?)\s*[-–—]\s*R[\$S]/i,
    // "... no valor de R$ 89,90 em UBER *TRIP."
    /R[\$S]\s*[\d.,]+(?:\s+em\s+\d{1,2}x(?:\s+de\s+R[\$S]\s*[\d.,]+)?)?\s+(?:em|no estabelecimento|na loja|no|na|para)\s+(.+?)(?:\.\s|$|\s+em\s+\d{2}\/\d{2}|\s+no\s+cart[aã]o|\s+com\s+seu\s+cart[aã]o)/i,
    // "Compra de R$ 45,50 aprovada no cartao final 9876 em IFOOD *IFOOD."
    /(?:aprovada|realizada)(?:\s+no\s+cart[aã]o[^.,-]*?)?\s+(?:em|no|na)\s+(.+?)(?:\.\s|$|\s+em\s+\d{2}\/\d{2}|\s+com\s+seu\s+cart[aã]o)/i,
    // "Pix enviado de R$ 50,00 para JOAO SILVA"
    /\bpara\s+(.+?)(?:\.\s|$|\s+em\s+\d{2}\/\d{2})/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) {
      const candidate = cleanEstablishment(match[1]);
      if (candidate && candidate.length >= 2 && !/^\d{2}\/\d{2}/.test(candidate)) {
        estabelecimento = candidate;
        break;
      }
    }
  }

  if (!estabelecimento) {
    const stripped = text
      .replace(/^ita[uú]\s*:?\s*/i, '')
      .replace(/compra\s+(?:aprovada|realizada)/gi, '')
      .replace(/no\s+valor\s+de/gi, '')
      .replace(/\bR[\$S]\s*[\d.,]+/gi, '')
      .replace(/(?:no\s+seu\s+|no\s+|com\s+seu\s+)?cart[aã]o(?:\s+ita[uú])?\s*(?:final\s*:?\s*\d{4})?/gi, '')
      .replace(/\d+%\s+do\s+limite\s+utilizado.*$/i, '')
      .replace(/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/g, '')
      .replace(/\b(?:as|às)\s*\d{2}[:h]\d{2}\b/gi, '');
    estabelecimento = cleanEstablishment(stripped) || 'Compra Itaú';
  }

  return {
    valor,
    estabelecimento,
    ...(ultimosDigitos ? { ultimosDigitos } : {}),
    ...(cartaoTexto ? { cartaoTexto } : {}),
    parcelas,
    valorEhParcela,
    data,
    tipo,
  };
}
