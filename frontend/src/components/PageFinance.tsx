import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, getToken } from '../lib/api';
import { subscribeRealtime } from '../lib/realtime';

interface Expense {
  _id: string;
  data: string;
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
}

interface CreditCard {
  _id: string;
  nome: string;
  bandeira: string;
  ultimosDigitos: string;
  diaFechamento: number;
  diaVencimento: number;
  limite?: number;
  responsavel: string;
  cor: string;
  ativo: boolean;
}

interface FinancePayload {
  mes: string;
  gastos: Expense[];
  resumo: {
    totalGeral: number;
    porResponsavel: Record<string, number>;
    porCategoria: Record<string, number>;
    porCartao?: Record<string, number>;
  };
}

interface CategorySuggestion {
  categoria: string;
  confianca: number;
  existente: boolean;
  categoriaId?: string;
}

interface ItauPreview {
  valor: number | null;
  estabelecimento: string;
  ultimosDigitos?: string;
  parcelas: number;
  valorEhParcela: boolean;
  data: string;
  faturaMes: string;
  tipo: string;
  cartao: { _id: string; nome: string; ultimosDigitos: string } | null;
}

type ExpenseFilter = 'all' | 'Vitor' | 'Sophia' | 'Mãe';

function labelResponsible(resp: string): string {
  if (resp === 'Vitor') return 'Eu (Vitor)';
  if (resp === 'Sophia') return 'Bebeco';
  return resp || 'Outro';
}
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  hourCycle: 'h23',
  timeZone: 'America/Sao_Paulo',
});

function currentYearMonth(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  return `${y}-${m}`;
}

function shiftYearMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 15));
  const label = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function toLocalDateInput(iso?: string): string {
  const parsed = iso ? new Date(iso) : new Date();
  const d = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${day}`;
}

const CARD_COLORS = ['#ff6b00', '#7c3aed', '#0ea5e9', '#10b981', '#e11d48', '#f59e0b', '#334155'];

export default function PageFinance() {
  const [selectedMonth, setSelectedMonth] = useState<string>(() => currentYearMonth());
  const [payload, setPayload] = useState<FinancePayload | null>(null);
  const [cards, setCards] = useState<CreditCard[]>([]);
  const [filter, setFilter] = useState<ExpenseFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [cardFilter, setCardFilter] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deletingId, setDeletingId] = useState('');

  // Edição inline na tabela / card mobile
  const [inlineEditId, setInlineEditId] = useState<string | null>(null);
  const [inlineForm, setInlineForm] = useState({
    data: '',
    estabelecimento: '',
    categoria: '',
    responsavel: 'Vitor',
    valor: '',
    cartaoId: '',
  });
  const [savingInline, setSavingInline] = useState(false);

  // Modal de Gasto
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseForm, setExpenseForm] = useState({
    valor: '',
    estabelecimento: '',
    categoria: 'Outros',
    responsavel: 'Vitor',
    cartaoId: '',
    data: toLocalDateInput(),
    parcelas: '1',
    valorTipo: 'total' as 'total' | 'parcela',
  });
  const [savingExpense, setSavingExpense] = useState(false);
  const [categorySuggestion, setCategorySuggestion] = useState<CategorySuggestion | null>(null);
  const [categoryLoading, setCategoryLoading] = useState(false);
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [suggestionConfirmed, setSuggestionConfirmed] = useState(false);
  const categoryTouchedRef = useRef(false);
  const categoryRequestId = useRef(0);

  // Modal de Cartão (CR)
  const [cardModalOpen, setCardModalOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<CreditCard | null>(null);
  const [cardForm, setCardForm] = useState({
    nome: '',
    bandeira: 'Visa',
    ultimosDigitos: '',
    diaFechamento: '10',
    diaVencimento: '17',
    responsavel: 'Vitor',
    cor: '#ff6b00',
  });
  const [savingCard, setSavingCard] = useState(false);

  // Modal Itaú iOS
  const [itauModalOpen, setItauModalOpen] = useState(false);
  const [itauMessage, setItauMessage] = useState('');
  const [itauPreview, setItauPreview] = useState<ItauPreview | null>(null);
  const [itauLoading, setItauLoading] = useState(false);
  const [itauFeedback, setItauFeedback] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [financeRes, cardsRes] = await Promise.all([
        api<FinancePayload>(`/finance?mes=${encodeURIComponent(selectedMonth)}`),
        api<{ cartoes: CreditCard[] }>('/finance/cards'),
      ]);
      setPayload(financeRes);
      setCards(cardsRes.cartoes ?? []);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível carregar as finanças.');
    } finally {
      setLoading(false);
    }
  }, [selectedMonth]);

  useEffect(() => {
    void loadData();
    return subscribeRealtime((action) => {
      if (action === 'RELOAD_FINANCE') void loadData();
    });
  }, [loadData]);

  useEffect(() => {
    const requestId = ++categoryRequestId.current;
    const estabelecimento = expenseForm.estabelecimento.trim();
    if (!expenseModalOpen || editingExpense || !estabelecimento) {
      setCategoryLoading(false);
      setCategorySuggestion(null);
      return;
    }

    setCategorySuggestion(null);
    setSuggestionConfirmed(false);
    const timer = window.setTimeout(async () => {
      setCategoryLoading(true);
      try {
        const suggestion = await api<CategorySuggestion>('/finance/categorize', {
          method: 'POST',
          body: JSON.stringify({ descricao: estabelecimento, estabelecimento }),
        });
        if (requestId !== categoryRequestId.current) return;
        setCategorySuggestion(suggestion);
        if (!categoryTouchedRef.current) {
          setExpenseForm((form) => ({ ...form, categoria: suggestion.categoria }));
        }
      } catch {
        if (requestId !== categoryRequestId.current) return;
        const fallback = { categoria: 'Outros', confianca: 0, existente: true };
        setCategorySuggestion(fallback);
        if (!categoryTouchedRef.current) {
          setExpenseForm((form) => ({ ...form, categoria: fallback.categoria }));
        }
      } finally {
        if (requestId === categoryRequestId.current) setCategoryLoading(false);
      }
    }, 500);

    return () => window.clearTimeout(timer);
  }, [editingExpense, expenseForm.estabelecimento, expenseModalOpen]);

  const categoryOptions = useMemo(
    () => [...new Set(payload?.gastos.map((expense) => expense.categoria) ?? [])]
      .sort((a, b) => a.localeCompare(b, 'pt-BR')),
    [payload]
  );

  const expenses = useMemo(() => {
    if (!payload) return [];
    return payload.gastos.filter((expense) => {
      const matchesResp = filter === 'all' || expense.responsavel === filter;
      const matchesCategory = !categoryFilter || expense.categoria === categoryFilter;
      const matchesCard = !cardFilter || expense.cartaoId === cardFilter;
      return matchesResp && matchesCategory && matchesCard;
    });
  }, [cardFilter, categoryFilter, filter, payload]);

  const totals = useMemo(() => {
    const result = { all: 0, vitor: 0, sophia: 0, mae: 0 };
    for (const expense of expenses) {
      result.all += expense.valor;
      if (expense.responsavel === 'Vitor') result.vitor += expense.valor;
      else if (expense.responsavel === 'Sophia') result.sophia += expense.valor;
      else if (expense.responsavel === 'Mãe') result.mae += expense.valor;
    }
    return {
      all: Number(result.all.toFixed(2)),
      vitor: Number(result.vitor.toFixed(2)),
      sophia: Number(result.sophia.toFixed(2)),
      mae: Number(result.mae.toFixed(2)),
    };
  }, [expenses]);

  const cardTotals = useMemo(() => {
    const map = new Map<string, number>();
    for (const expense of payload?.gastos ?? []) {
      if (!expense.cartaoId) continue;
      map.set(expense.cartaoId, Number(((map.get(expense.cartaoId) ?? 0) + expense.valor).toFixed(2)));
    }
    return map;
  }, [payload]);

  const categories = useMemo(() => {
    const totalsByCategory = new Map<string, number>();
    for (const expense of expenses) {
      totalsByCategory.set(
        expense.categoria,
        (totalsByCategory.get(expense.categoria) ?? 0) + expense.valor
      );
    }
    const total = [...totalsByCategory.values()].reduce((sum, value) => sum + value, 0);
    return [...totalsByCategory]
      .sort(([, a], [, b]) => b - a)
      .map(([name, value]) => ({
        name,
        value: Number(value.toFixed(2)),
        width: total > 0 ? `${(value / total) * 100}%` : '0%',
      }));
  }, [expenses]);

  const installmentPreview = useMemo(() => {
    const parcelas = Number(expenseForm.parcelas);
    const cleaned = expenseForm.valor.replace(/\./g, '').replace(',', '.');
    const num = Number(cleaned);
    if (!Number.isFinite(num) || num <= 0 || !Number.isInteger(parcelas) || parcelas <= 1) return null;
    if (expenseForm.valorTipo === 'parcela') {
      return `${parcelas}x de ${currency.format(num)} · Total ${currency.format(num * parcelas)}`;
    }
    return `${parcelas}x de ${currency.format(num / parcelas)} · Total ${currency.format(num)}`;
  }, [expenseForm.parcelas, expenseForm.valor, expenseForm.valorTipo]);

  const exportSpreadsheet = async () => {
    setExporting(true);
    setError('');
    try {
      const params = new URLSearchParams();
      params.set('mes', selectedMonth);
      if (categoryFilter) params.set('categoria', categoryFilter);
      const query = params.size > 0 ? `?${params.toString()}` : '';
      const response = await fetch(`/api/finance/exportar${query}`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (response.status === 401) {
        window.dispatchEvent(new Event('wd:unauthorized'));
        throw new Error('Sessão expirada. Entre novamente.');
      }
      if (!response.ok) throw new Error((await response.text()) || 'Falha ao exportar planilha.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `financeiro-${selectedMonth}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível exportar a planilha.');
    } finally {
      setExporting(false);
    }
  };

  const deleteExpense = async (expense: Expense) => {
    let deleteGroup = false;
    if (expense.parcelaGrupoId && expense.parcelaTotal && expense.parcelaTotal > 1) {
      const ok = window.confirm(
        `Este gasto é a parcela ${expense.parcelaAtual}/${expense.parcelaTotal} de ${expense.estabelecimento}.\n\nClique em OK para excluir TODAS as ${expense.parcelaTotal} parcelas, ou Cancelar para escolher excluir só esta.`
      );
      if (ok) {
        deleteGroup = true;
      } else {
        const onlyOne = window.confirm(`Excluir apenas a parcela ${expense.parcelaAtual}/${expense.parcelaTotal}?`);
        if (!onlyOne) return;
      }
    } else if (!window.confirm(`Excluir o gasto de ${expense.estabelecimento}?`)) {
      return;
    }

    setDeletingId(expense._id);
    setError('');
    try {
      const qs = deleteGroup ? '?escopo=grupo' : '';
      await api<void>(`/finance/${encodeURIComponent(expense._id)}${qs}`, { method: 'DELETE' });
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível excluir o gasto.');
    } finally {
      setDeletingId('');
    }
  };

  const openExpenseModal = (expense?: Expense) => {
    setEditingExpense(expense || null);
    categoryTouchedRef.current = false;
    setCategoryTouched(false);
    setCategorySuggestion(null);
    setSuggestionConfirmed(false);
    setExpenseForm(
      expense
        ? {
            valor: String(expense.valor).replace('.', ','),
            estabelecimento: expense.estabelecimento,
            categoria: expense.categoria,
            responsavel: expense.responsavel,
            cartaoId: expense.cartaoId || '',
            data: toLocalDateInput(expense.data),
            parcelas: String(expense.parcelaTotal || 1),
            valorTipo: 'total',
          }
        : {
            valor: '',
            estabelecimento: '',
            categoria: 'Outros',
            responsavel: 'Vitor',
            cartaoId: cards[0]?._id || '',
            data: toLocalDateInput(),
            parcelas: '1',
            valorTipo: 'total',
          }
    );
    setExpenseModalOpen(true);
  };

  const changeCategory = (categoria: string) => {
    categoryTouchedRef.current = true;
    setCategoryTouched(true);
    setSuggestionConfirmed(false);
    setExpenseForm((form) => ({ ...form, categoria }));
  };

  const useCategorySuggestion = () => {
    if (!categorySuggestion) return;
    categoryTouchedRef.current = false;
    setCategoryTouched(false);
    setExpenseForm((form) => ({ ...form, categoria: categorySuggestion.categoria }));
    setSuggestionConfirmed(true);
  };

  const saveExpense = async (event: FormEvent) => {
    event.preventDefault();
    setSavingExpense(true);
    setError('');
    try {
      const originalDay = editingExpense ? toLocalDateInput(editingExpense.data) : '';
      const isoDate = editingExpense && expenseForm.data === originalDay
        ? new Date(editingExpense.data).toISOString()
        : `${expenseForm.data}T12:00:00-03:00`;
      const body = {
        valor: expenseForm.valor,
        estabelecimento: expenseForm.estabelecimento,
        categoria: expenseForm.categoria,
        responsavel: expenseForm.responsavel,
        cartaoId: expenseForm.cartaoId || '',
        data: isoDate,
        local: editingExpense?.local || '',
        origem: editingExpense?.origem || 'iOS',
      };

      if (editingExpense) {
        await api<Expense>(`/finance/${editingExpense._id}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
      } else {
        await api('/finance/add', {
          method: 'POST',
          body: JSON.stringify({
            ...body,
            parcelas: Number(expenseForm.parcelas) || 1,
            valorTipo: expenseForm.valorTipo,
            categoriaFinal: true,
          }),
        });
      }
      setExpenseModalOpen(false);
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar o gasto.');
    } finally {
      setSavingExpense(false);
    }
  };

  // CRUD de Cartões (CR)
  const openCardModal = (card?: CreditCard) => {
    setEditingCard(card || null);
    setCardForm(
      card
        ? {
            nome: card.nome,
            bandeira: card.bandeira || 'Visa',
            ultimosDigitos: card.ultimosDigitos || '',
            diaFechamento: String(card.diaFechamento),
            diaVencimento: String(card.diaVencimento),
            responsavel: card.responsavel || 'Vitor',
            cor: card.cor || '#ff6b00',
          }
        : {
            nome: '',
            bandeira: 'Visa',
            ultimosDigitos: '',
            diaFechamento: '10',
            diaVencimento: '17',
            responsavel: 'Vitor',
            cor: '#ff6b00',
          }
    );
    setCardModalOpen(true);
  };

  const saveCard = async (event: FormEvent) => {
    event.preventDefault();
    setSavingCard(true);
    setError('');
    try {
      const payloadCard = {
        nome: cardForm.nome.trim(),
        bandeira: cardForm.bandeira.trim(),
        ultimosDigitos: cardForm.ultimosDigitos.replace(/\D/g, '').slice(0, 4),
        diaFechamento: Number(cardForm.diaFechamento),
        diaVencimento: Number(cardForm.diaVencimento),
        responsavel: cardForm.responsavel,
        cor: cardForm.cor,
      };
      if (editingCard) {
        await api<CreditCard>(`/finance/cards/${editingCard._id}`, {
          method: 'PATCH',
          body: JSON.stringify(payloadCard),
        });
      } else {
        await api<CreditCard>('/finance/cards', {
          method: 'POST',
          body: JSON.stringify(payloadCard),
        });
      }
      setCardModalOpen(false);
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar o cartão.');
    } finally {
      setSavingCard(false);
    }
  };

  const deleteCard = async (card: CreditCard) => {
    if (!window.confirm(`Excluir o cartão "${card.nome}"? Os gastos já registrados serão mantidos.`)) return;
    setError('');
    try {
      await api<void>(`/finance/cards/${encodeURIComponent(card._id)}`, { method: 'DELETE' });
      if (cardFilter === card._id) setCardFilter('');
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível excluir o cartão.');
    }
  };

  // Itaú iOS preview / ingestão manual
  const previewItau = async () => {
    if (!itauMessage.trim()) return;
    setItauLoading(true);
    setItauFeedback('');
    try {
      const res = await api<ItauPreview>('/finance/itau/preview', {
        method: 'POST',
        body: JSON.stringify({ mensagem: itauMessage }),
      });
      setItauPreview(res);
    } catch (cause) {
      setItauFeedback(cause instanceof Error ? cause.message : 'Falha ao analisar mensagem.');
    } finally {
      setItauLoading(false);
    }
  };

  const importItauMessage = async () => {
    if (!itauMessage.trim()) return;
    setItauLoading(true);
    setItauFeedback('');
    try {
      const res = await api<{ message: string; duplicado?: boolean }>('/finance/itau', {
        method: 'POST',
        body: JSON.stringify({ mensagem: itauMessage }),
      });
      setItauFeedback(res.message);
      setItauMessage('');
      setItauPreview(null);
      await loadData();
    } catch (cause) {
      setItauFeedback(cause instanceof Error ? cause.message : 'Não foi possível registrar a mensagem.');
    } finally {
      setItauLoading(false);
    }
  };

  const renderCategoryTag = (category: string) => {
    let hue = 0;
    for (let index = 0; index < category.length; index += 1) {
      hue = (hue * 31 + category.charCodeAt(index)) % 360;
    }
    return (
      <span
        className="finance-category-tag"
        style={{
          backgroundColor: `hsl(${hue} 75% 55% / 12%)`,
          color: `hsl(${hue} 75% 72%)`,
        }}
      >
        {category}
      </span>
    );
  };

  const renderDeleteButton = (expense: Expense) => (
    <button
      className="finance-delete"
      type="button"
      aria-label={`Excluir gasto de ${expense.estabelecimento}`}
      title="Excluir gasto"
      disabled={deletingId === expense._id}
      onClick={() => void deleteExpense(expense)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3" />
      </svg>
    </button>
  );

  const startInlineEdit = (expense: Expense) => {
    setError('');
    setInlineEditId(expense._id);
    setInlineForm({
      data: toLocalDateInput(expense.data),
      estabelecimento: expense.estabelecimento,
      categoria: expense.categoria,
      responsavel: expense.responsavel || 'Vitor',
      valor: String(expense.valor).replace('.', ','),
      cartaoId: expense.cartaoId || '',
    });
  };

  const cancelInlineEdit = () => {
    setInlineEditId(null);
  };

  const saveInlineEdit = async (expense: Expense) => {
    setSavingInline(true);
    setError('');
    try {
      const originalDay = toLocalDateInput(expense.data);
      const isoDate = inlineForm.data === originalDay
        ? new Date(expense.data).toISOString()
        : `${inlineForm.data}T12:00:00-03:00`;

      await api<Expense>(`/finance/${encodeURIComponent(expense._id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          data: isoDate,
          estabelecimento: inlineForm.estabelecimento.trim(),
          categoria: inlineForm.categoria.trim(),
          responsavel: inlineForm.responsavel,
          valor: inlineForm.valor,
          cartaoId: inlineForm.cartaoId || '',
        }),
      });
      setInlineEditId(null);
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar a edição.');
    } finally {
      setSavingInline(false);
    }
  };

  const renderActions = (expense: Expense) => (
    <div className="finance-row-actions">
      <button
        className="finance-delete"
        type="button"
        aria-label={`Editar gasto de ${expense.estabelecimento}`}
        title="Editar gasto inline"
        onClick={(event) => {
          event.stopPropagation();
          startInlineEdit(expense);
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20ZM14 7l3 3" />
        </svg>
      </button>
      {renderDeleteButton(expense)}
    </div>
  );

  return (
    <main className="finance-page">
      <header className="finance-header">
        <div className="finance-header-left">
          <h2 className="page-title">Finanças</h2>
          <div className="finance-month-nav" aria-label="Navegar por mês de fatura">
            <button
              className="btn ghost finance-month-btn"
              type="button"
              aria-label="Mês anterior"
              onClick={() => setSelectedMonth((m) => shiftYearMonth(m, -1))}
            >
              ‹
            </button>
            <strong className="finance-month-label">{formatMonthLabel(selectedMonth)}</strong>
            <button
              className="btn ghost finance-month-btn"
              type="button"
              aria-label="Próximo mês"
              onClick={() => setSelectedMonth((m) => shiftYearMonth(m, 1))}
            >
              ›
            </button>
          </div>
        </div>
        <div className="row finance-actions">
          <button className="btn" type="button" onClick={() => openExpenseModal()}>Novo Gasto</button>
          <button className="btn ghost" type="button" onClick={() => openCardModal()}>Novo Cartão</button>
          <button className="btn ghost" type="button" onClick={() => { setItauFeedback(''); setItauModalOpen(true); }}>
            Itaú iOS
          </button>
          <button
            className="btn ghost finance-refresh"
            type="button"
            aria-label={loading ? 'Atualizando finanças' : 'Atualizar finanças'}
            title="Atualizar finanças"
            disabled={loading}
            onClick={() => void loadData()}
          >
            <svg className={loading ? 'finance-refresh-icon is-loading' : 'finance-refresh-icon'} viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 7v5h-5M4 17v-5h5m-3.1-3A7 7 0 0 1 18 7l2 5M4 12l2 5a7 7 0 0 0 12.1 2" />
            </svg>
          </button>
          <button className="btn ghost finance-export" type="button" disabled={exporting} onClick={() => void exportSpreadsheet()}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4" />
            </svg>
            {exporting ? 'Exportando…' : 'Exportar Excel'}
          </button>
        </div>
      </header>

      {error && <p className="finance-error" role="alert">{error}</p>}
      {!payload ? (
        <p className="muted">Carregando finanças…</p>
      ) : (
        <>
          <section className="finance-summary" aria-label="Resumo mensal">
            <div className="finance-total finance-total-primary">
              <span>Total da Fatura / Mês</span>
              <strong className="finance-numeric">{currency.format(totals.all)}</strong>
            </div>
            <div className="finance-total">
              <span>Eu (Vitor)</span>
              <strong className="finance-numeric">{currency.format(totals.vitor)}</strong>
            </div>
            <div className="finance-total">
              <span>Bebeco</span>
              <strong className="finance-numeric">{currency.format(totals.sophia)}</strong>
            </div>
            {totals.mae > 0 && (
              <div className="finance-total">
                <span>Mãe</span>
                <strong className="finance-numeric">{currency.format(totals.mae)}</strong>
              </div>
            )}
          </section>

          <section className="finance-section" aria-labelledby="finance-cards-title">
            <div className="finance-section-head">
              <h3 id="finance-cards-title">Cartões de Crédito (CR)</h3>
              {cardFilter && (
                <button className="btn ghost" type="button" onClick={() => setCardFilter('')}>
                  Limpar filtro de cartão
                </button>
              )}
            </div>
            {cards.length === 0 ? (
              <p className="muted">Nenhum cartão cadastrado ainda. Cadastre seus cartões com dia de fechamento e vencimento para organizar faturas e parcelamentos.</p>
            ) : (
              <div className="finance-cards-grid">
                {cards.map((card) => {
                  const spent = cardTotals.get(card._id) ?? 0;
                  const isSelected = cardFilter === card._id;
                  return (
                    <article
                      key={card._id}
                      className={`finance-credit-card${isSelected ? ' is-selected' : ''}`}
                      style={{ borderTopColor: card.cor || '#ff6b00' }}
                      onClick={() => setCardFilter((curr) => (curr === card._id ? '' : card._id))}
                    >
                      <div className="finance-credit-card-top">
                        <div>
                          <strong>{card.nome}</strong>
                          <span className="finance-card-meta">
                            {card.bandeira || 'Cartão'}
                            {card.ultimosDigitos ? ` · •••• ${card.ultimosDigitos}` : ''}
                            {card.responsavel ? ` · ${labelResponsible(card.responsavel)}` : ''}
                          </span>
                        </div>
                        <div className="finance-row-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="finance-delete"
                            type="button"
                            title="Editar cartão"
                            aria-label={`Editar cartão ${card.nome}`}
                            onClick={() => openCardModal(card)}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20ZM14 7l3 3" />
                            </svg>
                          </button>
                          <button
                            className="finance-delete"
                            type="button"
                            title="Excluir cartão"
                            aria-label={`Excluir cartão ${card.nome}`}
                            onClick={() => void deleteCard(card)}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3" />
                            </svg>
                          </button>
                        </div>
                      </div>
                      <div className="finance-credit-card-dates">
                        <span>Fecha dia <strong>{String(card.diaFechamento).padStart(2, '0')}</strong></span>
                        <span>Vence dia <strong>{String(card.diaVencimento).padStart(2, '0')}</strong></span>
                      </div>
                      <div className="finance-credit-card-footer">
                        <strong className="finance-numeric">{currency.format(spent)}</strong>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section className="finance-section" aria-labelledby="finance-category-title">
            <h3 id="finance-category-title">Gastos por categoria</h3>
            {categories.length === 0 ? (
              <p className="muted">Ainda não há gastos para este filtro.</p>
            ) : (
              <div className="finance-chart" aria-label="Divisão dos gastos por categoria">
                {categories.map(({ name, value, width }) => (
                  <div className="finance-chart-row" key={name}>
                    <span className="finance-chart-label">{name}</span>
                    <div className="finance-chart-track">
                      <div className="finance-chart-bar" style={{ width }} />
                    </div>
                    <strong className="finance-chart-value finance-numeric">{currency.format(value)}</strong>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="finance-section" aria-labelledby="finance-expenses-title">
            <h3 id="finance-expenses-title">Gastos de {formatMonthLabel(selectedMonth)}</h3>
            <div className="finance-toolbar" aria-label="Filtros de gastos">
              <label className="finance-select">
                <span>Quem comprou</span>
                <select
                  value={filter}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (value === 'all' || value === 'Vitor' || value === 'Sophia' || value === 'Mãe') setFilter(value);
                  }}
                >
                  <option value="all">Todos</option>
                  <option value="Vitor">Eu (Vitor)</option>
                  <option value="Sophia">Bebeco</option>
                  <option value="Mãe">Mãe</option>
                </select>
              </label>
              <label className="finance-select">
                <span>Categoria</span>
                <select value={categoryFilter} onChange={(event) => setCategoryFilter(event.currentTarget.value)}>
                  <option value="">Todas</option>
                  {categoryOptions.map((category) => <option value={category} key={category}>{category}</option>)}
                </select>
              </label>
              {cards.length > 0 && (
                <label className="finance-select">
                  <span>Cartão</span>
                  <select value={cardFilter} onChange={(event) => setCardFilter(event.currentTarget.value)}>
                    <option value="">Todos</option>
                    {cards.map((c) => <option value={c._id} key={c._id}>{c.nome}</option>)}
                  </select>
                </label>
              )}
            </div>
            {expenses.length === 0 ? (
              <p className="muted">Nenhum gasto registrado para este filtro.</p>
            ) : (
              <>
                <div className="finance-table-wrap">
                  <table className="finance-table">
                    <thead>
                      <tr>
                        <th scope="col">Data</th>
                        <th scope="col">Estabelecimento</th>
                        <th scope="col">Categoria</th>
                        <th scope="col">Responsável</th>
                        <th scope="col" className="finance-value-column">Valor</th>
                        <th scope="col" className="finance-action-column">
                          <span className="finance-visually-hidden">Ações</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {expenses.map((expense) => {
                        const isEditing = inlineEditId === expense._id;
                        if (isEditing) {
                          const handleKeyDown = (e: KeyboardEvent) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void saveInlineEdit(expense);
                            } else if (e.key === 'Escape') {
                              cancelInlineEdit();
                            }
                          };
                          return (
                            <tr key={expense._id} className="finance-row-editing">
                              <td data-label="Data">
                                <input
                                  type="date"
                                  className="finance-inline-input"
                                  value={inlineForm.data}
                                  onKeyDown={handleKeyDown}
                                  onChange={(e) => setInlineForm((f) => ({ ...f, data: e.target.value }))}
                                />
                              </td>
                              <td data-label="Estabelecimento">
                                <div className="finance-inline-est">
                                  <input
                                    className="finance-inline-input"
                                    value={inlineForm.estabelecimento}
                                    maxLength={200}
                                    onKeyDown={handleKeyDown}
                                    onChange={(e) => setInlineForm((f) => ({ ...f, estabelecimento: e.target.value }))}
                                  />
                                  {cards.length > 0 && (
                                    <select
                                      className="finance-inline-select"
                                      value={inlineForm.cartaoId}
                                      onChange={(e) => setInlineForm((f) => ({ ...f, cartaoId: e.target.value }))}
                                    >
                                      <option value="">Sem cartão</option>
                                      {cards.map((c) => (
                                        <option key={c._id} value={c._id}>{c.nome}</option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                              </td>
                              <td data-label="Categoria">
                                <input
                                  className="finance-inline-input"
                                  value={inlineForm.categoria}
                                  maxLength={80}
                                  onKeyDown={handleKeyDown}
                                  onChange={(e) => setInlineForm((f) => ({ ...f, categoria: e.target.value }))}
                                />
                              </td>
                              <td data-label="Responsável">
                                <select
                                  className="finance-inline-select"
                                  value={inlineForm.responsavel}
                                  onChange={(e) => setInlineForm((f) => ({ ...f, responsavel: e.target.value }))}
                                >
                                  <option value="Vitor">Eu (Vitor)</option>
                                  <option value="Sophia">Bebeco</option>
                                  <option value="Mãe">Mãe</option>
                                  <option value="Eu e Bebeco">Eu e Bebeco (50% / 50%)</option>
                                </select>
                              </td>
                              <td data-label="Valor" className="finance-value-column">
                                <input
                                  inputMode="decimal"
                                  className="finance-inline-input finance-inline-value"
                                  value={inlineForm.valor}
                                  onKeyDown={handleKeyDown}
                                  onChange={(e) => setInlineForm((f) => ({ ...f, valor: e.target.value }))}
                                />
                              </td>
                              <td className="finance-action-column">
                                <div className="finance-row-actions">
                                  <button
                                    className="finance-inline-save"
                                    type="button"
                                    title="Salvar"
                                    aria-label="Salvar edição"
                                    disabled={savingInline}
                                    onClick={() => void saveInlineEdit(expense)}
                                  >
                                    ✓
                                  </button>
                                  <button
                                    className="finance-inline-cancel"
                                    type="button"
                                    title="Cancelar"
                                    aria-label="Cancelar edição"
                                    disabled={savingInline}
                                    onClick={cancelInlineEdit}
                                  >
                                    ✕
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        }

                        const respLabel = labelResponsible(expense.responsavel);
                        return (
                          <tr key={expense._id}>
                            <td data-label="Data" className="finance-numeric">{dateTime.format(new Date(expense.data))}</td>
                            <td data-label="Estabelecimento" className="finance-establishment">
                              <div className="finance-est-wrap">
                                <span>{expense.estabelecimento}</span>
                                <div className="finance-badges-inline">
                                  {expense.parcelaTotal && expense.parcelaTotal > 1 && (
                                    <span className="finance-installment-badge">
                                      {expense.parcelaAtual}/{expense.parcelaTotal}
                                    </span>
                                  )}
                                  {expense.cartaoNome && (
                                    <span className="finance-card-badge">{expense.cartaoNome}</span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td data-label="Categoria">
                              {renderCategoryTag(expense.categoria)}
                            </td>
                            <td data-label="Responsável">
                              <span className={`finance-origin-badge${expense.responsavel === 'Sophia' ? ' is-sophia' : ''}`}>
                                {respLabel}
                              </span>
                            </td>
                            <td data-label="Valor" className="finance-value-column finance-numeric">
                              {currency.format(expense.valor)}
                            </td>
                            <td className="finance-action-column">{renderActions(expense)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="finance-mobile-list">
                  {expenses.map((expense) => {
                    if (inlineEditId === expense._id) {
                      return (
                        <article className="finance-mobile-card finance-row-editing" key={expense._id}>
                          <div className="finance-inline-mobile">
                            <input
                              className="finance-inline-input"
                              placeholder="Estabelecimento"
                              value={inlineForm.estabelecimento}
                              onChange={(e) => setInlineForm((f) => ({ ...f, estabelecimento: e.target.value }))}
                            />
                            <div className="finance-form-row">
                              <input
                                inputMode="decimal"
                                className="finance-inline-input"
                                placeholder="Valor"
                                value={inlineForm.valor}
                                onChange={(e) => setInlineForm((f) => ({ ...f, valor: e.target.value }))}
                              />
                              <input
                                type="date"
                                className="finance-inline-input"
                                value={inlineForm.data}
                                onChange={(e) => setInlineForm((f) => ({ ...f, data: e.target.value }))}
                              />
                            </div>
                            <div className="finance-form-row">
                              <input
                                className="finance-inline-input"
                                placeholder="Categoria"
                                value={inlineForm.categoria}
                                onChange={(e) => setInlineForm((f) => ({ ...f, categoria: e.target.value }))}
                              />
                              <select
                                className="finance-inline-select"
                                value={inlineForm.responsavel}
                                onChange={(e) => setInlineForm((f) => ({ ...f, responsavel: e.target.value }))}
                              >
                                <option value="Vitor">Eu (Vitor)</option>
                                <option value="Sophia">Bebeco</option>
                                <option value="Mãe">Mãe</option>
                                <option value="Eu e Bebeco">Eu e Bebeco (50% / 50%)</option>
                              </select>
                            </div>
                            {cards.length > 0 && (
                              <select
                                className="finance-inline-select"
                                value={inlineForm.cartaoId}
                                onChange={(e) => setInlineForm((f) => ({ ...f, cartaoId: e.target.value }))}
                              >
                                <option value="">Sem cartão</option>
                                {cards.map((c) => (
                                  <option key={c._id} value={c._id}>{c.nome}</option>
                                ))}
                              </select>
                            )}
                            <div className="finance-inline-mobile-actions">
                              <button className="btn ghost" type="button" disabled={savingInline} onClick={cancelInlineEdit}>
                                Cancelar
                              </button>
                              <button className="btn" type="button" disabled={savingInline} onClick={() => void saveInlineEdit(expense)}>
                                {savingInline ? 'Salvando…' : 'Salvar'}
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    }
                    return (
                      <article className="finance-mobile-card" key={expense._id}>
                        <div className="finance-mobile-card-top">
                          <div>
                            <span className="finance-mobile-date finance-numeric">{dateTime.format(new Date(expense.data))}</span>
                            <strong className="finance-mobile-establishment">{expense.estabelecimento}</strong>
                            <div className="finance-badges-inline">
                              {expense.parcelaTotal && expense.parcelaTotal > 1 && (
                                <span className="finance-installment-badge">
                                  {expense.parcelaAtual}/{expense.parcelaTotal}
                                </span>
                              )}
                              {expense.cartaoNome && (
                                <span className="finance-card-badge">{expense.cartaoNome}</span>
                              )}
                            </div>
                          </div>
                          {renderActions(expense)}
                        </div>
                        <div className="finance-mobile-card-bottom">
                          <strong className="finance-mobile-value finance-numeric">{currency.format(expense.valor)}</strong>
                          <span className={`finance-origin-badge${expense.responsavel === 'Sophia' ? ' is-sophia' : ''}`}>
                            {labelResponsible(expense.responsavel)}
                          </span>
                          {renderCategoryTag(expense.categoria)}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </>
      )}

      {/* MODAL: NOVO / EDITAR GASTO (COM PARCELAMENTO E CARTÃO) */}
      {expenseModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingExpense) setExpenseModalOpen(false);
          }}
        >
          <form className="modal finance-expense-modal" onSubmit={saveExpense}>
            <header className="modal-head">
              <h3>{editingExpense ? 'Editar gasto' : 'Novo gasto'}</h3>
              <button className="modal-close" type="button" aria-label="Fechar" onClick={() => setExpenseModalOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </header>

            <div className="finance-form-row">
              <label className="field">
                <span>Valor</span>
                <input
                  inputMode="decimal"
                  value={expenseForm.valor}
                  required
                  placeholder="0,00"
                  onChange={(event) => setExpenseForm((form) => ({ ...form, valor: event.target.value }))}
                />
              </label>
              <label className="field">
                <span>Data</span>
                <input
                  type="date"
                  value={expenseForm.data}
                  required
                  onChange={(event) => setExpenseForm((form) => ({ ...form, data: event.target.value }))}
                />
              </label>
            </div>
            {error && <p className="finance-error" role="alert">{error}</p>}

            <label className="field">
              <span>Estabelecimento</span>
              <input
                value={expenseForm.estabelecimento}
                required
                maxLength={200}
                onChange={(event) => setExpenseForm((form) => ({ ...form, estabelecimento: event.target.value }))}
              />
            </label>

            <label className="field">
              <span>Categoria</span>
              <input
                value={expenseForm.categoria}
                required
                maxLength={80}
                onChange={(event) => changeCategory(event.target.value)}
              />
            </label>

            {!editingExpense && (
              <div className="finance-category-suggestion" aria-live="polite">
                {categoryLoading ? (
                  <span className="finance-category-loading">
                    <span className="finance-category-spinner" aria-hidden="true" /> Categorizando…
                  </span>
                ) : categorySuggestion && (
                  <>
                    <span className={categorySuggestion.confianca === 0 ? 'finance-category-fallback' : 'finance-category-chip'}>
                      {categorySuggestion.confianca === 0 ? 'IA indisponível · Outros' : 'Sugerido pela IA'}
                    </span>
                    <button
                      className="finance-category-confirm"
                      type="button"
                      disabled={suggestionConfirmed}
                      onClick={useCategorySuggestion}
                    >
                      {categoryTouched ? 'Usar sugestão' : suggestionConfirmed ? 'Confirmado' : 'Confirmar'}
                    </button>
                  </>
                )}
              </div>
            )}

            <div className="finance-form-row">
              <label className="field">
                <span>Cartão (CR)</span>
                <select
                  value={expenseForm.cartaoId}
                  onChange={(event) => setExpenseForm((form) => ({ ...form, cartaoId: event.target.value }))}
                >
                  <option value="">Sem cartão / Débito / Pix</option>
                  {cards.map((c) => (
                    <option key={c._id} value={c._id}>
                      {c.nome}{c.ultimosDigitos ? ` (•••• ${c.ultimosDigitos})` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Quem comprou</span>
                <select
                  value={expenseForm.responsavel}
                  onChange={(event) => setExpenseForm((form) => ({ ...form, responsavel: event.target.value }))}
                >
                  <option value="Vitor">Eu (Vitor)</option>
                  <option value="Sophia">Bebeco</option>
                  <option value="Mãe">Mãe</option>
                  <option value="Eu e Bebeco">Eu e Bebeco (50% / 50%)</option>
                </select>
              </label>
            </div>

            {!editingExpense && (
              <>
                <div className="finance-form-row">
                  <label className="field">
                    <span>Parcelas</span>
                    <select
                      value={expenseForm.parcelas}
                      onChange={(event) => setExpenseForm((form) => ({ ...form, parcelas: event.target.value }))}
                    >
                      <option value="1">1x (À vista)</option>
                      {Array.from({ length: 23 }, (_, i) => i + 2).map((n) => (
                        <option key={n} value={String(n)}>{n}x</option>
                      ))}
                      <option value="36">36x</option>
                      <option value="48">48x</option>
                    </select>
                  </label>
                  {Number(expenseForm.parcelas) > 1 && (
                    <label className="field">
                      <span>O valor informado é</span>
                      <select
                        value={expenseForm.valorTipo}
                        onChange={(event) =>
                          setExpenseForm((form) => ({
                            ...form,
                            valorTipo: event.target.value === 'parcela' ? 'parcela' : 'total',
                          }))
                        }
                      >
                        <option value="total">Total da compra</option>
                        <option value="parcela">Valor de cada parcela</option>
                      </select>
                    </label>
                  )}
                </div>
                {installmentPreview && (
                  <p className="finance-installment-preview">{installmentPreview}</p>
                )}
              </>
            )}

            <footer className="modal-foot">
              <button className="btn ghost" type="button" onClick={() => setExpenseModalOpen(false)}>Cancelar</button>
              <button className="btn" type="submit" disabled={savingExpense}>{savingExpense ? 'Salvando…' : 'Salvar'}</button>
            </footer>
          </form>
        </div>
      )}

      {/* MODAL: CRUD DE CARTÃO DE CRÉDITO (CR) */}
      {cardModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingCard) setCardModalOpen(false);
          }}
        >
          <form className="modal finance-expense-modal" onSubmit={saveCard}>
            <header className="modal-head">
              <h3>{editingCard ? 'Editar Cartão (CR)' : 'Novo Cartão de Crédito (CR)'}</h3>
              <button className="modal-close" type="button" aria-label="Fechar" onClick={() => setCardModalOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </header>

            <label className="field">
              <span>Nome do cartão</span>
              <input
                value={cardForm.nome}
                required
                maxLength={80}
                placeholder="Ex: Itaú Platinum"
                onChange={(e) => setCardForm((f) => ({ ...f, nome: e.target.value }))}
              />
            </label>

            <div className="finance-form-row">
              <label className="field">
                <span>Bandeira</span>
                <select value={cardForm.bandeira} onChange={(e) => setCardForm((f) => ({ ...f, bandeira: e.target.value }))}>
                  <option>Visa</option>
                  <option>Mastercard</option>
                  <option>Elo</option>
                  <option>Amex</option>
                  <option>Outro</option>
                </select>
              </label>
              <label className="field">
                <span>Últimos 4 dígitos (Itaú iOS)</span>
                <input
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="1234"
                  value={cardForm.ultimosDigitos}
                  onChange={(e) => setCardForm((f) => ({ ...f, ultimosDigitos: e.target.value.replace(/\D/g, '').slice(0, 4) }))}
                />
              </label>
            </div>

            <div className="finance-form-row">
              <label className="field">
                <span>Dia de fechamento</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={cardForm.diaFechamento}
                  onChange={(e) => setCardForm((f) => ({ ...f, diaFechamento: e.target.value }))}
                />
              </label>
              <label className="field">
                <span>Dia de vencimento</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={cardForm.diaVencimento}
                  onChange={(e) => setCardForm((f) => ({ ...f, diaVencimento: e.target.value }))}
                />
              </label>
            </div>

            <div className="finance-form-row">
              <div className="field">
                <span>Cor do cartão</span>
                <div className="finance-color-picker">
                  {CARD_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`finance-color-dot${cardForm.cor === color ? ' is-active' : ''}`}
                      style={{ backgroundColor: color }}
                      aria-label={`Cor ${color}`}
                      onClick={() => setCardForm((f) => ({ ...f, cor: color }))}
                    />
                  ))}
                </div>
              </div>
              <label className="field">
                <span>Responsável</span>
                <select value={cardForm.responsavel} onChange={(e) => setCardForm((f) => ({ ...f, responsavel: e.target.value }))}>
                  <option value="Vitor">Eu (Vitor)</option>
                  <option value="Sophia">Bebeco</option>
                  <option value="Mãe">Mãe</option>
                  <option value="Compartilhado">Compartilhado</option>
                </select>
              </label>
            </div>

            <footer className="modal-foot">
              <button className="btn ghost" type="button" onClick={() => setCardModalOpen(false)}>Cancelar</button>
              <button className="btn" type="submit" disabled={savingCard}>{savingCard ? 'Salvando…' : 'Salvar cartão'}</button>
            </footer>
          </form>
        </div>
      )}

      {/* MODAL: INTEGRAÇÃO ITAÚ (iOS) */}
      {itauModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !itauLoading) setItauModalOpen(false);
          }}
        >
          <div className="modal finance-expense-modal">
            <header className="modal-head">
              <h3>Integração Itaú (iOS Atalhos)</h3>
              <button className="modal-close" type="button" aria-label="Fechar" onClick={() => setItauModalOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </header>

            <p className="muted" style={{ fontSize: '.85rem', margin: 0 }}>
              Envie o texto bruto da notificação/SMS do Itaú direto para <code>POST /api/finance/itau</code> com o header <code>x-api-token</code>. O servidor extrai valor, estabelecimento, parcelas, cartão (pelos 4 dígitos) e evita duplicatas automaticamente.
            </p>

            <pre className="finance-code-snippet">{`POST ${window.location.origin}/api/finance/itau
Headers: { "x-api-token": "<SEU_TOKEN>", "Content-Type": "application/json" }
Body: {
  "mensagem": "<Texto do SMS>",
  "local": "<Localização Atual>",
  "responsavel": "<Eu | Mãe | Bebeco | Eu e Bebeco>"
}`}</pre>

            <label className="field">
              <span>Testar ou importar mensagem do Itaú</span>
              <textarea
                rows={3}
                placeholder="Ex: Compra aprovada no seu cartao final 1234 em 11/12/2026 as 14:32 no valor de R$ 240,00 em 3x em MERCADO LIVRE."
                value={itauMessage}
                onChange={(e) => setItauMessage(e.target.value)}
              />
            </label>

            {itauPreview && (
              <div className="finance-itau-preview">
                <div><strong>Estabelecimento:</strong> {itauPreview.estabelecimento}</div>
                <div><strong>Valor:</strong> {itauPreview.valor !== null ? currency.format(itauPreview.valor) : 'Não identificado'}</div>
                <div><strong>Parcelas:</strong> {itauPreview.parcelas}x {itauPreview.valorEhParcela ? '(valor da parcela)' : '(valor total)'}</div>
                <div><strong>Cartão:</strong> {itauPreview.cartao ? `${itauPreview.cartao.nome} (•••• ${itauPreview.cartao.ultimosDigitos})` : (itauPreview.ultimosDigitos ? `Final ${itauPreview.ultimosDigitos} (não cadastrado)` : 'Não identificado')}</div>
                <div><strong>Fatura:</strong> {itauPreview.faturaMes}</div>
              </div>
            )}

            {itauFeedback && <p className="finance-installment-preview">{itauFeedback}</p>}

            <footer className="modal-foot">
              <button className="btn ghost" type="button" disabled={itauLoading || !itauMessage.trim()} onClick={() => void previewItau()}>
                Testar leitura
              </button>
              <button className="btn" type="button" disabled={itauLoading || !itauMessage.trim()} onClick={() => void importItauMessage()}>
                {itauLoading ? 'Processando…' : 'Registrar gasto'}
              </button>
            </footer>
          </div>
        </div>
      )}
    </main>
  );
}
