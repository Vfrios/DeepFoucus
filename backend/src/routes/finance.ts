import { NextFunction, Request, Response, Router } from 'express';
import ExcelJS from 'exceljs';
import { Collection, Filter, MongoServerError, ObjectId } from 'mongodb';
import { FinanceCategory, findSimilarCategory, normalizeCategoryName, suggestExpenseCategory } from '../lib/financeCategories';
import {
  addMonthsToDate,
  addMonthsToYearMonth,
  computeBillingMonth,
  CreditCard,
  formatYearMonth,
  getSaoPauloParts,
  monthRangeFromYearMonth,
  splitInstallmentAmounts,
} from '../lib/financeCards';
import { parseBrazilianCurrency, parseItauMessage } from '../lib/itauParser';
import { getDb } from '../lib/mongo';
import { notifyAndroid } from '../lib/realtime';
import { apiTokenAuth } from '../middleware/apiToken';
import { jwtAuth } from '../middleware/jwtAuth';
import { requireRole } from '../middleware/requireRole';

export interface Expense {
  _id?: ObjectId;
  data: Date;
  valor: number;
  estabelecimento: string;
  local: string;
  responsavel: string;
  categoria: string;
  origem: string;
  cartaoId?: string;
  cartaoNome?: string;
  faturaMes?: string;
  parcelaGrupoId?: string;
  parcelaAtual?: number;
  parcelaTotal?: number;
  valorTotalCompra?: number;
  mensagemOriginal?: string;
}

interface FinanceSummary {
  totalGeral: number;
  porResponsavel: Record<string, number>;
  porCategoria: Record<string, number>;
  porCartao: Record<string, number>;
}

const r = Router();
const collection = async (): Promise<Collection<Expense>> =>
  (await getDb()).collection<Expense>('finance');
const categoryCollection = async (): Promise<Collection<FinanceCategory>> =>
  (await getDb()).collection<FinanceCategory>('categories');
const cardCollection = async (): Promise<Collection<CreditCard>> =>
  (await getDb()).collection<CreditCard>('credit_cards');

const exportOrigins = new Set(['iOS-Vitor', 'iOS-Sophia']);
const financeRole = requireRole(['owner', 'finance']);

function financeWriteAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.header('x-api-token')) {
    apiTokenAuth(req, res, next);
    return;
  }
  jwtAuth(req, res, () => financeRole(req, res, next));
}

export function currentMonthRange(now = new Date()): { start: Date; end: Date } {
  const { year, month } = getSaoPauloParts(now);
  const start = new Date(`${year}-${String(month).padStart(2, '0')}-01T00:00:00-03:00`);
  const end = new Date(`${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01T00:00:00-03:00`);
  return { start, end };
}

export function summarize(expenses: Expense[]): FinanceSummary {
  const summary: FinanceSummary = { totalGeral: 0, porResponsavel: {}, porCategoria: {}, porCartao: {} };
  for (const expense of expenses) {
    summary.totalGeral += expense.valor;
    summary.porResponsavel[expense.responsavel] =
      (summary.porResponsavel[expense.responsavel] ?? 0) + expense.valor;
    summary.porCategoria[expense.categoria] =
      (summary.porCategoria[expense.categoria] ?? 0) + expense.valor;
    if (expense.cartaoNome) {
      summary.porCartao[expense.cartaoNome] =
        (summary.porCartao[expense.cartaoNome] ?? 0) + expense.valor;
    }
  }
  summary.totalGeral = Number(summary.totalGeral.toFixed(2));
  for (const totals of [summary.porResponsavel, summary.porCategoria, summary.porCartao]) {
    for (const key of Object.keys(totals)) totals[key] = Number(totals[key].toFixed(2));
  }
  return summary;
}

export function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0', , zone, , offsetHourText = '0', offsetMinuteText = '0'] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const offsetHour = Number(offsetHourText);
  const offsetMinute = Number(offsetMinuteText);
  const localDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    localDate.getUTCFullYear() !== year ||
    localDate.getUTCMonth() !== month - 1 ||
    localDate.getUTCDate() !== day ||
    localDate.getUTCHours() !== hour ||
    localDate.getUTCMinutes() !== minute ||
    localDate.getUTCSeconds() !== second ||
    (zone !== 'Z' && (offsetHour > 23 || offsetMinute > 59))
  ) {
    return null;
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function parseAmount(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? money(value) : null;
  }
  if (typeof value !== 'string') return null;
  return parseBrazilianCurrency(value);
}

function parseDayOfMonth(value: unknown): number | null {
  const num = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(num) || num < 1 || num > 31) return null;
  return num;
}

function parseInstallmentsCount(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return 1;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(num) || num < 1 || num > 48) return null;
  return num;
}

export function buildExpensePatch(body: Record<string, unknown>):
  | { set: Partial<Expense>; unset?: Record<string, ''>; error?: never }
  | { set?: never; unset?: never; error: string } {
  const set: Partial<Expense> = {};
  const unset: Record<string, ''> = {};

  if (body.valor !== undefined) {
    const valor = parseAmount(body.valor);
    if (valor === null) return { error: 'valor inválido' };
    set.valor = valor;
  }
  if (body.data !== undefined) {
    const data = parseIsoDate(body.data);
    if (!data) return { error: 'data inválida' };
    set.data = data;
  }
  if (body.faturaMes !== undefined) {
    if (body.faturaMes === '' || body.faturaMes === null) {
      unset.faturaMes = '';
    } else if (typeof body.faturaMes === 'string' && /^\d{4}-\d{2}$/.test(body.faturaMes.trim())) {
      set.faturaMes = body.faturaMes.trim();
    } else {
      return { error: 'faturaMes inválida (use YYYY-MM)' };
    }
  }
  for (const field of ['estabelecimento', 'local', 'responsavel', 'categoria', 'origem'] as const) {
    if (body[field] === undefined) continue;
    const value = typeof body[field] === 'string' ? body[field].trim() : '';
    if ((!value && ['estabelecimento', 'responsavel', 'categoria'].includes(field)) || value.length > 200) {
      return { error: `${field} inválido` };
    }
    set[field] = value;
  }
  if (body.cartaoId !== undefined) {
    if (body.cartaoId === '' || body.cartaoId === null) {
      unset.cartaoId = '';
      unset.cartaoNome = '';
    } else if (typeof body.cartaoId === 'string' && ObjectId.isValid(body.cartaoId)) {
      set.cartaoId = body.cartaoId;
    } else {
      return { error: 'cartaoId inválido' };
    }
  }
  return Object.keys(set).length || Object.keys(unset).length
    ? { set, ...(Object.keys(unset).length ? { unset } : {}) }
    : { error: 'nenhum campo para atualizar' };
}

interface CategoryResult {
  categoria: string;
  confianca: number;
  existente: boolean;
  categoriaId?: string;
}

async function categorizeExpense(description: string): Promise<CategoryResult> {
  const categories = await (await categoryCollection()).find().toArray();
  const suggestion = await suggestExpenseCategory(description, categories);
  let selected = findSimilarCategory(suggestion.categoria, categories);

  if (!selected && !suggestion.existente) {
    const nomeNormalizado = normalizeCategoryName(suggestion.categoria);
    const now = new Date();
    try {
      const result = await (await categoryCollection()).insertOne({
        nome: suggestion.categoria,
        nomeNormalizado,
        sinonimos: [],
        criadoPor: 'ia',
        criadoEm: now,
        atualizadoEm: now,
      });
      return {
        categoria: suggestion.categoria,
        confianca: suggestion.confianca,
        existente: false,
        categoriaId: String(result.insertedId),
      };
    } catch (error) {
      if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
      const duplicate = await (await categoryCollection()).findOne({ nomeNormalizado });
      if (!duplicate) throw error;
      selected = duplicate;
    }
  }

  if (!selected) {
    selected = categories.find((category) => normalizeCategoryName(category.nome) === 'outro');
  }
  return {
    categoria: selected?.nome ?? 'Outros',
    confianca: suggestion.confianca,
    existente: true,
    ...(selected?._id ? { categoriaId: String(selected._id) } : {}),
  };
}

function money(value: number): number {
  return Number(value.toFixed(2));
}

let defaultCardsEnsured = false;

async function ensureDefaultCards(): Promise<void> {
  if (defaultCardsEnsured) return;
  const col = await cardCollection();
  const now = new Date();
  const defaults: Array<Omit<CreditCard, '_id'>> = [
    {
      nome: 'Azul Itaú Visa (Eu)',
      bandeira: 'Visa',
      ultimosDigitos: '7780',
      diaFechamento: 10,
      diaVencimento: 17,
      responsavel: 'Vitor',
      cor: '#0ea5e9',
      ativo: true,
      criadoEm: now,
      atualizadoEm: now,
    },
    {
      nome: 'Azul Itaú Visa (Bebeco)',
      bandeira: 'Visa',
      ultimosDigitos: '0826',
      diaFechamento: 10,
      diaVencimento: 17,
      responsavel: 'Sophia',
      cor: '#7c3aed',
      ativo: true,
      criadoEm: now,
      atualizadoEm: now,
    },
  ];

  for (const preset of defaults) {
    const exists = await col.findOne({ ultimosDigitos: preset.ultimosDigitos });
    if (!exists) {
      await col.insertOne(preset);
    }
  }
  defaultCardsEnsured = true;
}

function resolveResponsible(raw: string): { split: boolean; targets: string[] } {
  const cleaned = raw.trim();
  const norm = cleaned
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (
    !norm ||
    norm === 'eu' ||
    norm === 'vitor'
  ) {
    return { split: false, targets: ['Vitor'] };
  }
  if (
    (norm.includes('eu') && (norm.includes('bebeco') || norm.includes('sophia'))) ||
    (norm.includes('vitor') && (norm.includes('bebeco') || norm.includes('sophia'))) ||
    norm.includes('compartilhad') ||
    norm.includes('50')
  ) {
    return { split: true, targets: ['Vitor', 'Sophia'] };
  }
  if (norm === 'bebeco' || norm === 'sophia') {
    return { split: false, targets: ['Sophia'] };
  }
  if (norm === 'mae') {
    return { split: false, targets: ['Mãe'] };
  }
  return { split: false, targets: [cleaned] };
}

async function createExpenseWithSplit(params: {
  date: Date;
  amount: number;
  estabelecimento: string;
  local: string;
  responsavelRaw: string;
  categoria: string;
  origem: string;
  card?: CreditCard | null;
  parcelas: number;
  valorTipo: 'total' | 'parcela';
  mensagemOriginal?: string;
}): Promise<Expense[]> {
  const { split, targets } = resolveResponsible(params.responsavelRaw);
  if (!split) {
    return createExpenseEntries({
      ...params,
      responsavel: targets[0],
    });
  }

  // Divisão 50% / 50% entre Vitor (7780) e Sophia/Bebeco (0826)
  const halves = splitInstallmentAmounts(params.amount, 2);
  const colCards = await cardCollection();
  const cardVitor = (await colCards.findOne({ ultimosDigitos: '7780' })) ?? params.card ?? null;
  const cardBebeco = (await colCards.findOne({ ultimosDigitos: '0826' })) ?? params.card ?? null;

  const [createdVitor, createdBebeco] = await Promise.all([
    createExpenseEntries({
      ...params,
      amount: halves[0],
      responsavel: 'Vitor',
      card: cardVitor,
    }),
    createExpenseEntries({
      ...params,
      amount: halves[1],
      responsavel: 'Sophia',
      card: cardBebeco,
    }),
  ]);

  return [...createdVitor, ...createdBebeco];
}

async function findCardByHint(hint: string): Promise<CreditCard | null> {
  const trimmed = hint.trim();
  if (!trimmed) return null;

  const cardsCol = await cardCollection();
  if (ObjectId.isValid(trimmed)) {
    const byId = await cardsCol.findOne({ _id: new ObjectId(trimmed) });
    if (byId) return byId;
  }

  const digitsMatch = /(\d{4})\b/.exec(trimmed);
  if (digitsMatch?.[1]) {
    const byDigits = await cardsCol.findOne({ ultimosDigitos: digitsMatch[1] });
    if (byDigits) return byDigits;
  }

  const normalizedHint = trimmed.toLocaleLowerCase('pt-BR');
  const allCards = await cardsCol.find().toArray();
  return (
    allCards.find((c) => c.nome.toLocaleLowerCase('pt-BR') === normalizedHint) ??
    allCards.find((c) => {
      const cardName = c.nome.toLocaleLowerCase('pt-BR');
      return cardName.includes(normalizedHint) || normalizedHint.includes(cardName);
    }) ??
    null
  );
}

async function createExpenseEntries(params: {
  date: Date;
  amount: number;
  estabelecimento: string;
  local: string;
  responsavel: string;
  categoria: string;
  origem: string;
  card?: CreditCard | null;
  parcelas: number;
  valorTipo: 'total' | 'parcela';
  mensagemOriginal?: string;
}): Promise<Expense[]> {
  const {
    date,
    amount,
    estabelecimento,
    local,
    responsavel,
    categoria,
    origem,
    card,
    parcelas,
    valorTipo,
    mensagemOriginal,
  } = params;

  const firstBillingMonth = computeBillingMonth(date, card?.diaFechamento);

  if (parcelas <= 1) {
    const expense: Expense = {
      data: date,
      valor: money(amount),
      estabelecimento,
      local,
      responsavel,
      categoria,
      origem,
      faturaMes: firstBillingMonth,
      ...(card?._id ? { cartaoId: String(card._id), cartaoNome: card.nome } : {}),
      ...(mensagemOriginal ? { mensagemOriginal } : {}),
    };
    const result = await (await collection()).insertOne(expense);
    return [{ ...expense, _id: result.insertedId }];
  }

  const totalCompra = valorTipo === 'parcela' ? money(amount * parcelas) : money(amount);
  const installmentAmounts = valorTipo === 'parcela'
    ? Array.from({ length: parcelas }, () => money(amount))
    : splitInstallmentAmounts(totalCompra, parcelas);

  const grupoId = new ObjectId().toHexString();
  const docs: Expense[] = installmentAmounts.map((parcelValue, index) => ({
    data: addMonthsToDate(date, index),
    valor: parcelValue,
    estabelecimento,
    local,
    responsavel,
    categoria,
    origem,
    faturaMes: addMonthsToYearMonth(firstBillingMonth, index),
    parcelaGrupoId: grupoId,
    parcelaAtual: index + 1,
    parcelaTotal: parcelas,
    valorTotalCompra: totalCompra,
    ...(card?._id ? { cartaoId: String(card._id), cartaoNome: card.nome } : {}),
    ...(mensagemOriginal ? { mensagemOriginal } : {}),
  }));

  const insertResult = await (await collection()).insertMany(docs);
  return docs.map((doc, idx) => ({ ...doc, _id: insertResult.insertedIds[idx] }));
}

export function createFinanceWorkbook(expenses: Expense[]): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'LOSAI';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('Finanças');

  sheet.columns = [
    { width: 22 },
    { width: 14 },
    { width: 28 },
    { width: 22 },
    { width: 12 },
    { width: 18 },
    { width: 20 },
    { width: 14 },
  ];
  sheet.addTable({
    name: 'Despesas',
    ref: 'A1',
    headerRow: true,
    columns: [
      { name: 'Data' },
      { name: 'Valor' },
      { name: 'Estabelecimento' },
      { name: 'Cartão' },
      { name: 'Parcela' },
      { name: 'Responsável' },
      { name: 'Categoria' },
      { name: 'Origem' },
    ],
    rows: expenses.map((expense) => [
      expense.data,
      expense.valor,
      expense.estabelecimento,
      expense.cartaoNome || '-',
      expense.parcelaTotal && expense.parcelaTotal > 1
        ? `${expense.parcelaAtual ?? 1}/${expense.parcelaTotal}`
        : 'À vista',
      expense.responsavel,
      expense.categoria,
      expense.origem,
    ]),
  });
  const totalsByResponsible = new Map<string, number>();
  for (const expense of expenses) {
    totalsByResponsible.set(
      expense.responsavel,
      money((totalsByResponsible.get(expense.responsavel) ?? 0) + expense.valor)
    );
  }
  sheet.addRow([]);
  sheet.addRow(['Totais por responsável']);
  sheet.addRow(['Responsável', 'Total']);
  for (const [responsible, total] of [...totalsByResponsible].sort(([a], [b]) => a.localeCompare(b))) {
    sheet.addRow([responsible, total]);
  }
  const totalRow = sheet.addRow(['Total geral', money(expenses.reduce((sum, expense) => sum + expense.valor, 0))]);
  totalRow.font = { bold: true };
  sheet.getColumn(1).numFmt = 'dd/mm/yyyy hh:mm';
  sheet.getColumn(2).numFmt = '"R$" #,##0.00';
  sheet.getColumn(2).alignment = { horizontal: 'right' };
  sheet.getColumn(2).eachCell((cell, rowNumber) => {
    if (rowNumber > expenses.length + 3) cell.numFmt = '"R$" #,##0.00';
  });
  return workbook;
}

/* ===========================
 * CRUD DE CARTÕES DE CRÉDITO
 * =========================== */

r.get('/cards', jwtAuth, financeRole, async (_req, res, next) => {
  try {
    await ensureDefaultCards();
    const cards = await (await cardCollection())
      .find()
      .sort({ nome: 1 })
      .toArray();
    res.json({
      cartoes: cards.map((card) => ({ ...card, _id: String(card._id) })),
    });
  } catch (error) {
    next(error);
  }
});

r.post('/cards', jwtAuth, financeRole, async (req, res, next) => {
  const body = req.body as Record<string, unknown> | undefined;
  const nome = typeof body?.nome === 'string' ? body.nome.trim() : '';
  const bandeira = typeof body?.bandeira === 'string' ? body.bandeira.trim() : '';
  const ultimosDigitos = typeof body?.ultimosDigitos === 'string'
    ? body.ultimosDigitos.replace(/\D/g, '').slice(0, 4)
    : '';
  const diaFechamento = parseDayOfMonth(body?.diaFechamento);
  const diaVencimento = parseDayOfMonth(body?.diaVencimento);
  const responsavel = typeof body?.responsavel === 'string' && body.responsavel.trim()
    ? body.responsavel.trim()
    : 'Vitor';
  const cor = typeof body?.cor === 'string' && body.cor.trim() ? body.cor.trim().slice(0, 32) : '#ff6b00';

  let limite: number | undefined;
  if (body?.limite !== undefined && body.limite !== '' && body.limite !== null) {
    const parsedLimite = parseAmount(body.limite);
    if (parsedLimite === null) {
      res.status(400).json({ error: 'limite inválido' });
      return;
    }
    limite = parsedLimite;
  }

  if (!nome || nome.length > 80) {
    res.status(400).json({ error: 'nome do cartão inválido' });
    return;
  }
  if (ultimosDigitos && ultimosDigitos.length !== 4) {
    res.status(400).json({ error: 'últimos dígitos deve ter exatamente 4 números' });
    return;
  }
  if (diaFechamento === null) {
    res.status(400).json({ error: 'dia de fechamento deve estar entre 1 e 31' });
    return;
  }
  if (diaVencimento === null) {
    res.status(400).json({ error: 'dia de vencimento deve estar entre 1 e 31' });
    return;
  }

  try {
    const now = new Date();
    const card: CreditCard = {
      nome,
      bandeira,
      ultimosDigitos,
      diaFechamento,
      diaVencimento,
      ...(limite !== undefined ? { limite } : {}),
      responsavel,
      cor,
      ativo: body?.ativo !== false,
      criadoEm: now,
      atualizadoEm: now,
    };
    const result = await (await cardCollection()).insertOne(card);
    notifyAndroid('RELOAD_FINANCE');
    res.status(201).json({ ...card, _id: String(result.insertedId) });
  } catch (error) {
    next(error);
  }
});

r.patch('/cards/:id', jwtAuth, financeRole, async (req, res, next) => {
  if (!ObjectId.isValid(req.params.id)) {
    res.status(400).json({ error: 'id inválido' });
    return;
  }
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const set: Partial<CreditCard> = {};
  const unset: Record<string, ''> = {};

  if (body.nome !== undefined) {
    const nome = typeof body.nome === 'string' ? body.nome.trim() : '';
    if (!nome || nome.length > 80) { res.status(400).json({ error: 'nome inválido' }); return; }
    set.nome = nome;
  }
  if (body.bandeira !== undefined) {
    set.bandeira = typeof body.bandeira === 'string' ? body.bandeira.trim().slice(0, 40) : '';
  }
  if (body.ultimosDigitos !== undefined) {
    const digits = typeof body.ultimosDigitos === 'string' ? body.ultimosDigitos.replace(/\D/g, '') : '';
    if (digits && digits.length !== 4) {
      res.status(400).json({ error: 'últimos dígitos deve ter 4 números' });
      return;
    }
    set.ultimosDigitos = digits;
  }
  if (body.diaFechamento !== undefined) {
    const day = parseDayOfMonth(body.diaFechamento);
    if (day === null) { res.status(400).json({ error: 'dia de fechamento inválido' }); return; }
    set.diaFechamento = day;
  }
  if (body.diaVencimento !== undefined) {
    const day = parseDayOfMonth(body.diaVencimento);
    if (day === null) { res.status(400).json({ error: 'dia de vencimento inválido' }); return; }
    set.diaVencimento = day;
  }
  if (body.limite !== undefined) {
    if (body.limite === '' || body.limite === null) {
      unset.limite = '';
    } else {
      const parsed = parseAmount(body.limite);
      if (parsed === null) { res.status(400).json({ error: 'limite inválido' }); return; }
      set.limite = parsed;
    }
  }
  if (body.responsavel !== undefined) {
    const resp = typeof body.responsavel === 'string' ? body.responsavel.trim() : '';
    if (!resp || resp.length > 80) { res.status(400).json({ error: 'responsavel inválido' }); return; }
    set.responsavel = resp;
  }
  if (body.cor !== undefined && typeof body.cor === 'string') {
    set.cor = body.cor.trim().slice(0, 32);
  }
  if (body.ativo !== undefined && typeof body.ativo === 'boolean') {
    set.ativo = body.ativo;
  }

  if (!Object.keys(set).length && !Object.keys(unset).length) {
    res.status(400).json({ error: 'nenhum campo para atualizar' });
    return;
  }

  set.atualizadoEm = new Date();

  try {
    const updateDoc: Record<string, unknown> = { $set: set };
    if (Object.keys(unset).length) updateDoc.$unset = unset;
    const updated = await (await cardCollection()).findOneAndUpdate(
      { _id: new ObjectId(req.params.id) },
      updateDoc,
      { returnDocument: 'after' }
    );
    if (!updated) {
      res.status(404).json({ error: 'cartão não encontrado' });
      return;
    }
    if (set.nome) {
      await (await collection()).updateMany(
        { cartaoId: req.params.id },
        { $set: { cartaoNome: set.nome } }
      );
    }
    notifyAndroid('RELOAD_FINANCE');
    res.json({ ...updated, _id: String(updated._id) });
  } catch (error) {
    next(error);
  }
});

r.delete('/cards/:id', jwtAuth, financeRole, async (req, res, next) => {
  if (!ObjectId.isValid(req.params.id)) {
    res.status(400).json({ error: 'id inválido' });
    return;
  }
  try {
    const result = await (await cardCollection()).deleteOne({ _id: new ObjectId(req.params.id) });
    if (!result.deletedCount) {
      res.status(404).json({ error: 'cartão não encontrado' });
      return;
    }
    notifyAndroid('RELOAD_FINANCE');
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

/* ===========================
 * INTEGRAÇÃO ITAÚ (iOS)
 * =========================== */

r.post('/itau/preview', jwtAuth, financeRole, async (req, res, next) => {
  const body = req.body as { mensagem?: unknown; texto?: unknown } | undefined;
  const raw = typeof body?.mensagem === 'string'
    ? body.mensagem
    : typeof body?.texto === 'string'
      ? body.texto
      : '';
  if (!raw.trim() || raw.length > 2000) {
    res.status(400).json({ error: 'mensagem inválida' });
    return;
  }
  try {
    const parsed = parseItauMessage(raw);
    let matchedCard: CreditCard | null = null;
    if (parsed.ultimosDigitos) {
      matchedCard = await (await cardCollection()).findOne({ ultimosDigitos: parsed.ultimosDigitos });
    }
    const faturaMes = computeBillingMonth(parsed.data, matchedCard?.diaFechamento);
    res.json({
      ...parsed,
      data: parsed.data.toISOString(),
      faturaMes,
      cartao: matchedCard ? { _id: String(matchedCard._id), nome: matchedCard.nome, ultimosDigitos: matchedCard.ultimosDigitos } : null,
    });
  } catch (error) {
    next(error);
  }
});

r.post('/itau', financeWriteAuth, async (req, res, next) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const rawMessage = typeof body.mensagem === 'string'
    ? body.mensagem.trim()
    : typeof body.texto === 'string'
      ? body.texto.trim()
      : '';

  if (!rawMessage || rawMessage.length > 2000) {
    res.status(400).json({ error: 'envie o campo mensagem (ou texto) com a notificação/SMS do Itaú' });
    return;
  }

  try {
    await ensureDefaultCards();
    const parsed = parseItauMessage(rawMessage);
    const valorOverride = body.valor !== undefined ? parseAmount(body.valor) : null;
    const valor = valorOverride ?? parsed.valor;
    if (valor === null) {
      res.status(422).json({
        error: 'Não foi possível identificar o valor na mensagem do Itaú.',
        parsed,
      });
      return;
    }

    const estabelecimento = (typeof body.estabelecimento === 'string' && body.estabelecimento.trim())
      ? body.estabelecimento.trim().slice(0, 200)
      : parsed.estabelecimento;

    let card: CreditCard | null = null;
    if (typeof body.cartaoId === 'string' && ObjectId.isValid(body.cartaoId)) {
      card = await (await cardCollection()).findOne({ _id: new ObjectId(body.cartaoId) });
    } else if (parsed.ultimosDigitos) {
      card = await (await cardCollection()).findOne({ ultimosDigitos: parsed.ultimosDigitos });
    }

    const responsavelRaw = (typeof body.responsavel === 'string' && body.responsavel.trim())
      ? body.responsavel.trim().slice(0, 80)
      : (card?.responsavel && card.responsavel !== 'Compartilhado' ? card.responsavel : 'Vitor');

    const origem = (typeof body.origem === 'string' && body.origem.trim())
      ? body.origem.trim().slice(0, 80)
      : 'iOS';

    const local = typeof body.local === 'string' ? body.local.trim().slice(0, 200) : '';

    // Deduplicação: evita registrar duas vezes a mesma notificação em janela de 2 minutos
    const twoMinutesAgo = new Date(parsed.data.getTime() - 2 * 60 * 1000);
    const twoMinutesAhead = new Date(parsed.data.getTime() + 2 * 60 * 1000);
    const existing = await (await collection()).findOne({
      estabelecimento,
      data: { $gte: twoMinutesAgo, $lte: twoMinutesAhead },
      $or: [
        { mensagemOriginal: rawMessage },
        { valor },
      ],
    });
    if (existing) {
      res.status(200).json({
        message: 'Gasto já registrado anteriormente (duplicata ignorada).',
        duplicado: true,
        gasto: { ...existing, _id: String(existing._id) },
      });
      return;
    }

    let categoria = typeof body.categoria === 'string' ? body.categoria.trim() : '';
    if (!categoria || categoria.toLocaleLowerCase('pt-BR') === 'outros') {
      const suggestion = await categorizeExpense(estabelecimento);
      categoria = suggestion.categoria;
    }

    const parcelas = body.parcelas !== undefined
      ? (parseInstallmentsCount(body.parcelas) ?? parsed.parcelas)
      : parsed.parcelas;

    const created = await createExpenseWithSplit({
      date: parsed.data,
      amount: valor,
      estabelecimento,
      local,
      responsavelRaw,
      categoria,
      origem,
      card,
      parcelas,
      valorTipo: parsed.valorEhParcela ? 'parcela' : 'total',
      mensagemOriginal: rawMessage,
    });

    notifyAndroid('RELOAD_FINANCE');
    const isSplit = resolveResponsible(responsavelRaw).split;
    res.status(201).json({
      message: isSplit
        ? 'Compra dividida 50/50 entre Eu e Bebeco registrada com sucesso.'
        : created.length > 1
          ? `Compra parcelada em ${created.length}x registrada com sucesso.`
          : 'Gasto do Itaú registrado com sucesso.',
      duplicado: false,
      gasto: { ...created[0], _id: String(created[0]._id) },
      registrosCriados: created.length,
      cartaoDetectado: card ? { _id: String(card._id), nome: card.nome } : null,
    });
  } catch (error) {
    next(error);
  }
});

/* ===========================
 * CATEGORIZAÇÃO E GASTOS
 * =========================== */

r.post('/categorize', financeWriteAuth, async (req, res, next) => {
  const body = req.body as { descricao?: unknown; estabelecimento?: unknown } | undefined;
  const descricao = typeof body?.descricao === 'string' ? body.descricao.trim() : '';
  const estabelecimento = typeof body?.estabelecimento === 'string' ? body.estabelecimento.trim() : '';
  if (
    !descricao ||
    descricao.length > 500 ||
    estabelecimento.length > 200 ||
    (body?.descricao !== undefined && typeof body.descricao !== 'string') ||
    (body?.estabelecimento !== undefined && typeof body.estabelecimento !== 'string')
  ) {
    res.status(400).json({ error: 'descricao ou estabelecimento inválido' });
    return;
  }

  try {
    const fullDescription = [descricao, estabelecimento]
      .filter(Boolean)
      .filter((value, index, values) => values.findIndex((entry) => entry.toLocaleLowerCase('pt-BR') === value.toLocaleLowerCase('pt-BR')) === index)
      .join(' - ');
    const result = await categorizeExpense(fullDescription);
    if (result.confianca === 0) {
      console.warn('[finance] category inference unavailable; using fallback category');
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
});

r.post('/add', financeWriteAuth, async (req, res, next) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  // Atalho inteligente: se vier "mensagem" ou "texto" sem valor/estabelecimento, usa o parser do Itaú
  const rawMessage = typeof body.mensagem === 'string'
    ? body.mensagem.trim()
    : typeof body.texto === 'string'
      ? body.texto.trim()
      : '';
  const parsedItau = rawMessage ? parseItauMessage(rawMessage) : null;

  const amount = body.valor !== undefined ? parseAmount(body.valor) : (parsedItau?.valor ?? null);
  const date = body.data !== undefined ? parseIsoDate(body.data) : (parsedItau?.data ?? new Date());

  if (!date) {
    res.status(400).json({ error: 'data deve ser ISO 8601 com fuso horário' });
    return;
  }
  if (amount === null) {
    res.status(400).json({ error: 'valor inválido' });
    return;
  }

  const estabelecimentoRaw = typeof body.estabelecimento === 'string'
    ? body.estabelecimento
    : (parsedItau?.estabelecimento ?? '');
  const localRaw = typeof body.local === 'string' ? body.local : '';
  const responsavelRaw = typeof body.responsavel === 'string' ? body.responsavel : 'Vitor';
  const origemRaw = typeof body.origem === 'string'
    ? body.origem
    : (responsavelRaw.trim().toLocaleLowerCase('pt-BR') === 'sophia' ? 'iOS-Sophia' : 'iOS-Vitor');

  if (!estabelecimentoRaw.trim() || estabelecimentoRaw.trim().length > 200) {
    res.status(400).json({ error: 'estabelecimento inválido' });
    return;
  }
  if (!responsavelRaw.trim() || responsavelRaw.trim().length > 200) {
    res.status(400).json({ error: 'responsavel inválido' });
    return;
  }
  if (localRaw.trim().length > 200 || origemRaw.trim().length > 200) {
    res.status(400).json({ error: 'local ou origem inválido' });
    return;
  }
  if (body.categoria !== undefined && (typeof body.categoria !== 'string' || body.categoria.length > 80)) {
    res.status(400).json({ error: 'categoria inválida' });
    return;
  }
  if (body.categoriaFinal !== undefined && typeof body.categoriaFinal !== 'boolean') {
    res.status(400).json({ error: 'categoriaFinal inválida' });
    return;
  }

  const parcelas = body.parcelas !== undefined
    ? parseInstallmentsCount(body.parcelas)
    : (parsedItau?.parcelas ?? 1);
  if (parcelas === null) {
    res.status(400).json({ error: 'parcelas deve ser um inteiro entre 1 e 48' });
    return;
  }

  const valorTipo: 'total' | 'parcela' = body.valorTipo === 'parcela'
    ? 'parcela'
    : (body.valorTipo === 'total' ? 'total' : (parsedItau?.valorEhParcela ? 'parcela' : 'total'));

  try {
    let card: CreditCard | null = null;
    if (typeof body.cartaoId === 'string' && body.cartaoId.trim()) {
      if (!ObjectId.isValid(body.cartaoId.trim())) {
        res.status(400).json({ error: 'cartaoId inválido' });
        return;
      }
      card = await (await cardCollection()).findOne({ _id: new ObjectId(body.cartaoId.trim()) });
    } else if (typeof body.cartao === 'string' && body.cartao.trim()) {
      card = await findCardByHint(body.cartao);
    } else if (typeof body.cartaoNome === 'string' && body.cartaoNome.trim()) {
      card = await findCardByHint(body.cartaoNome);
    } else if (parsedItau?.ultimosDigitos) {
      card = await (await cardCollection()).findOne({ ultimosDigitos: parsedItau.ultimosDigitos });
    }

    const estabelecimento = estabelecimentoRaw.trim();
    let categoria = typeof body.categoria === 'string' ? body.categoria.trim() : '';
    if ((!categoria || categoria.toLocaleLowerCase('pt-BR') === 'outros') && body.categoriaFinal !== true) {
      const suggestion = await categorizeExpense(estabelecimento);
      categoria = suggestion.categoria;
    }

    const created = await createExpenseWithSplit({
      date,
      amount,
      estabelecimento,
      local: localRaw.trim(),
      responsavelRaw: responsavelRaw.trim(),
      categoria: categoria || 'Outros',
      origem: origemRaw.trim() || 'iOS',
      card,
      parcelas,
      valorTipo,
      ...(rawMessage ? { mensagemOriginal: rawMessage } : {}),
    });

    notifyAndroid('RELOAD_FINANCE');
    res.status(201).json({
      message: created.length > 1
        ? `Compra parcelada em ${created.length}x registrada com sucesso.`
        : 'Gasto registrado com sucesso.',
      gasto: { ...created[0], _id: String(created[0]._id) },
      parcelasCriadas: created.length,
    });
  } catch (error) {
    next(error);
  }
});

r.get('/', jwtAuth, financeRole, async (req, res, next) => {
  try {
    const mesParam = typeof req.query.mes === 'string' ? req.query.mes.trim() : '';
    const { year, month } = getSaoPauloParts(new Date());
    const targetMonth = mesParam || formatYearMonth(year, month);
    const range = monthRangeFromYearMonth(targetMonth);
    if (!range) {
      res.status(400).json({ error: 'mes inválido (use YYYY-MM)' });
      return;
    }

    const filter: Filter<Expense> = {
      $or: [
        { faturaMes: targetMonth },
        { faturaMes: { $exists: false }, data: { $gte: range.start, $lt: range.end } },
      ],
    };

    if (typeof req.query.cartaoId === 'string' && req.query.cartaoId.trim()) {
      filter.cartaoId = req.query.cartaoId.trim();
    }

    const expenses = await (await collection())
      .find(filter)
      .sort({ data: -1 })
      .toArray();

    res.json({
      mes: targetMonth,
      gastos: expenses.map((expense) => ({ ...expense, _id: String(expense._id) })),
      resumo: summarize(expenses),
    });
  } catch (error) {
    next(error);
  }
});

r.get('/exportar', jwtAuth, financeRole, async (req, res, next) => {
  try {
    const origin = req.query.origem;
    if (origin !== undefined && (typeof origin !== 'string' || !exportOrigins.has(origin))) {
      res.status(400).json({ error: 'origem inválida' });
      return;
    }
    const category = req.query.categoria;
    if (category !== undefined && (typeof category !== 'string' || !category.trim() || category.length > 80)) {
      res.status(400).json({ error: 'categoria inválida' });
      return;
    }
    const mesParam = typeof req.query.mes === 'string' ? req.query.mes.trim() : '';
    const filters: Filter<Expense> = {};
    if (typeof origin === 'string') filters.origem = origin;
    if (typeof category === 'string') filters.categoria = category;
    if (mesParam) {
      const range = monthRangeFromYearMonth(mesParam);
      if (!range) {
        res.status(400).json({ error: 'mes inválido' });
        return;
      }
      filters.$or = [
        { faturaMes: mesParam },
        { faturaMes: { $exists: false }, data: { $gte: range.start, $lt: range.end } },
      ];
    }

    const expenses = await (await collection())
      .find(filters)
      .sort({ data: -1 })
      .toArray();
    const workbook = createFinanceWorkbook(expenses);
    const buffer = await workbook.xlsx.writeBuffer();
    res
      .status(200)
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .setHeader('Content-Disposition', 'attachment; filename="financeiro.xlsx"')
      .send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

r.patch('/:id', jwtAuth, financeRole, async (req, res, next) => {
  if (!ObjectId.isValid(req.params.id)) { res.status(400).json({ error: 'id inválido' }); return; }
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const patch = buildExpensePatch(body);
  if (patch.error || !patch.set) { res.status(400).json({ error: patch.error ?? 'nenhum campo para atualizar' }); return; }
  try {
    await ensureDefaultCards();
    const col = await collection();
    const targetId = new ObjectId(req.params.id);

    // Se alterou o responsável para "Eu e Bebeco" (divisão 50/50)
    const respInfo = typeof patch.set.responsavel === 'string'
      ? resolveResponsible(patch.set.responsavel)
      : null;

    if (respInfo?.split) {
      const existing = await col.findOne({ _id: targetId });
      if (!existing) { res.status(404).json({ error: 'gasto não encontrado' }); return; }

      const fullAmount = patch.set.valor ?? existing.valor;
      const halves = splitInstallmentAmounts(fullAmount, 2);
      const colCards = await cardCollection();
      const cardVitor = await colCards.findOne({ ultimosDigitos: '7780' });
      const cardBebeco = await colCards.findOne({ ultimosDigitos: '0826' });

      const baseFields: Partial<Expense> = {
        ...patch.set,
        data: patch.set.data ?? existing.data,
        estabelecimento: patch.set.estabelecimento ?? existing.estabelecimento,
        categoria: patch.set.categoria ?? existing.categoria,
        local: patch.set.local ?? existing.local,
        origem: patch.set.origem ?? existing.origem,
      };

      const vitorUpdate: Partial<Expense> = {
        ...baseFields,
        valor: halves[0],
        responsavel: 'Vitor',
        ...(cardVitor?._id ? { cartaoId: String(cardVitor._id), cartaoNome: cardVitor.nome } : {}),
      };

      const updatedVitor = await col.findOneAndUpdate(
        { _id: targetId },
        { $set: vitorUpdate },
        { returnDocument: 'after' }
      );

      const { _id: _ignoredId, ...existingRest } = existing;
      const bebecoDoc: Expense = {
        ...existingRest,
        ...baseFields,
        valor: halves[1],
        responsavel: 'Sophia',
        ...(cardBebeco?._id ? { cartaoId: String(cardBebeco._id), cartaoNome: cardBebeco.nome } : {}),
      };
      await col.insertOne(bebecoDoc);

      notifyAndroid('RELOAD_FINANCE');
      res.json({ ...(updatedVitor ?? existing), _id: String(targetId), dividido: true });
      return;
    }

    if (respInfo && !respInfo.split) {
      patch.set.responsavel = respInfo.targets[0];
    }

    if (patch.set.cartaoId) {
      const card = await (await cardCollection()).findOne({ _id: new ObjectId(patch.set.cartaoId) });
      if (card) {
        patch.set.cartaoNome = card.nome;
      }
    }
    const updateDoc: Record<string, unknown> = {};
    if (Object.keys(patch.set).length) updateDoc.$set = patch.set;
    if (patch.unset && Object.keys(patch.unset).length) updateDoc.$unset = patch.unset;

    const expense = await col.findOneAndUpdate(
      { _id: targetId },
      updateDoc,
      { returnDocument: 'after' }
    );
    if (!expense) { res.status(404).json({ error: 'gasto não encontrado' }); return; }
    notifyAndroid('RELOAD_FINANCE');
    res.json({ ...expense, _id: String(expense._id) });
  } catch (error) { next(error); }
});

r.delete('/:id', jwtAuth, financeRole, async (req, res, next) => {
  if (!ObjectId.isValid(req.params.id)) {
    res.status(400).json({ error: 'id inválido' });
    return;
  }

  try {
    const col = await collection();
    const escopo = typeof req.query.escopo === 'string' ? req.query.escopo : '';
    if (escopo === 'grupo') {
      const target = await col.findOne({ _id: new ObjectId(req.params.id) });
      if (!target) {
        res.status(404).json({ error: 'gasto não encontrado' });
        return;
      }
      if (target.parcelaGrupoId) {
        await col.deleteMany({ parcelaGrupoId: target.parcelaGrupoId });
      } else {
        await col.deleteOne({ _id: target._id });
      }
      notifyAndroid('RELOAD_FINANCE');
      res.status(204).end();
      return;
    }

    const result = await col.deleteOne({ _id: new ObjectId(req.params.id) });
    if (!result.deletedCount) {
      res.status(404).json({ error: 'gasto não encontrado' });
      return;
    }
    notifyAndroid('RELOAD_FINANCE');
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

export default r;
