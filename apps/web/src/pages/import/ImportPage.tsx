import { addYearMonths, suggestRulePattern, todayIn } from '@finapp/core';
import type {
  Account,
  AiImportBatchResponse,
  AiImportSuggestion,
  BalanceCheck,
  ImportPreview,
  ImportRow,
} from '@finapp/shared';
import { useQueryClient } from '@tanstack/react-query';
import { FileUp, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, spacePath } from '../../lib/api';
import { BalanceCheckCard } from '../../components/BalanceCheckCard';
import { AiLoadingBanner } from '../../components/AiLoadingBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu, type SelectMenuOption } from '../../components/SelectMenu';
import { useToast } from '../../components/Toast';
import { monthLabel } from '../../lib/dates';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import {
  useAccounts,
  useCards,
  useCategories,
  useCategoryMutations,
  useCategoryRules,
  useCreateAccount,
  useDeleteCategoryRule,
  useImport,
  useSpaceId,
  useTransactions,
} from '../../lib/queries';
import { readTextFile } from '../../lib/read-text';
import { errorText } from '../transactions/EntryForm';

interface Line extends ImportRow {
  selected: boolean;
  chosenCategory: string;
  saveRule: boolean;
  treatAsTransfer: boolean;
  transferAccountId: string;
  linkInvoice: boolean;
  invoiceCardId: string;
  invoiceRefMonth: string;
  /** Fatura de cartão: criar parcelamento k..N ou reposicionar plano deslocado (12.4). */
  installmentAction: 'none' | 'create' | 'replan';
  /** Movimentação especial confirmada pelo usuário na conta (17.2). */
  specialKind: '' | 'reimbursement' | 'third_party' | 'loan_given' | 'loan_received';
  reimbursesTransactionId: string;
  /** Sugestão opcional da IA local (15.4). */
  aiSuggestion?: AiImportSuggestion | null;
}

const DUP_TEXT = {
  exact: 'Já importado antes',
  possible: 'Parece repetido de outra importação',
} as const;

/** O que acontece com um item que casou com um lançamento da conta. */
function matchText(l: Line, hidden: boolean): string {
  if (!l.match) return '';
  const what = `“${l.match.description}” de ${formatDate(l.match.date)}`;
  if (l.match.kind === 'settled') return `Você já lançou ${what}: não vai duplicar.`;
  const diff = l.match.amount !== l.amount ? ` (previsto ${money(l.match.amount, hidden)})` : '';
  const fromOther = l.match.accountName
    ? ` (estava na conta ${l.match.accountName} · será confirmado nesta conta)`
    : '';
  return `Confirma o previsto ${what}${fromOther}${diff}.`;
}

function HowItWorks() {
  return (
    <details className="card card--pad">
      <summary>Como funciona (primeira vez e todo mês)</summary>
      <div className="stack legal__body">
        <p>
          <strong>Meses anteriores:</strong> se o extrato tiver itens de antes do dia em que você
          começou a conta no app, a tela pergunta se quer trazê-los. O app ajusta o começo da conta
          sozinho e o saldo de hoje continua o mesmo. Pode importar um mês de cada vez, em qualquer
          ordem.
        </p>
        <p>
          <strong>Todo mês:</strong> baixe o extrato do mês no app do banco e importe. Pode pegar um
          período maior sem medo: o que já foi importado é reconhecido e fica de fora.
        </p>
        <p>
          <strong>Sem duplicar:</strong> se você já lançou à mão, o app liga o seu lançamento ao
          extrato em vez de criar outro. Se era um previsto (salário, conta fixa, parcela de
          dívida), ele é confirmado com o valor e a data do banco.
        </p>
        <p>
          <strong>Cadastre cada compromisso uma vez só</strong>, no lugar mais específico e na conta
          (ou cartão) que paga: empréstimo de alguém em Dívidas (pessoa), boleto da construtora como
          parte do imóvel na planta, assinatura no cartão em Fixas apontando para o cartão. Assim o
          extrato confirma o previsto em vez de criar outro.
        </p>
        <p>
          <strong>Formato:</strong> prefira OFX (o mais confiável). CSV também funciona; se as
          saídas vierem positivas, marque &quot;Inverter os sinais&quot;.
        </p>
        <p>
          <strong>Cartão de crédito:</strong> em &quot;Importar para&quot;, escolha o cartão e o mês
          da fatura, e use o arquivo daquela fatura (no Nubank: Fatura › Exportar). Compras que você
          já lançou e parcelas de parcelamentos do app são reconhecidas.
        </p>
      </div>
    </details>
  );
}

function Rules() {
  const rules = useCategoryRules();
  const remove = useDeleteCategoryRule();
  const items = rules.data ?? [];
  if (items.length === 0) return null;
  return (
    <details className="card card--pad">
      <summary>Regras de categoria ({items.length})</summary>
      <p className="muted">
        Quando a descrição contém o trecho, a categoria é preenchida na importação.
      </p>
      <ul className="list">
        {items.map((r) => (
          <li key={r.id} className="row-link">
            <span className="row-link__main">
              <strong>“{r.pattern}”</strong>
              <span className="muted">{r.categoryName}</span>
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Apagar regra ${r.pattern}`}
              onClick={() => remove.mutate(r.id)}
            >
              <Trash2 size={18} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Importação de extrato OFX/CSV: prévia, duplicados e categorias por regra. */
export function ImportPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const initialTarget = searchParams.get('conta')
    ? `acc:${searchParams.get('conta')}`
    : searchParams.get('cartao')
      ? `card:${searchParams.get('cartao')}`
      : '';
  const initialMonth = searchParams.get('mes') ?? '';
  const rawReturn = searchParams.get('retorno') ?? '';
  const returnTo = rawReturn.startsWith('/') && !rawReturn.startsWith('//') ? rawReturn : '';
  const toast = useToast();
  const { hidden } = useHiddenValues();
  const spaceId = useSpaceId();
  const accounts = useAccounts();
  const createAccount = useCreateAccount();
  const cards = useCards();
  const categories = useCategories();
  const categoryMutations = useCategoryMutations();
  const recentExpensesQuery = useTransactions({ type: 'expense', status: 'settled' });
  const recentExpenses = useMemo(
    () => recentExpensesQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [recentExpensesQuery.data],
  );
  const { preview, commit, balanceCheck: checkBalance } = useImport();
  const input = useRef<HTMLInputElement>(null);
  // `acc:<id>` (extrato de conta) ou `card:<id>` (fatura de cartão).
  const [targetValue, setTargetValue] = useState(initialTarget);
  const [invoiceMonth, setInvoiceMonth] = useState(initialMonth);
  const [invert, setInvert] = useState(false);
  const [file, setFile] = useState<{
    name: string;
    content: string;
    format: 'ofx' | 'csv' | 'pdf' | 'image';
  } | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [counts, setCounts] = useState<ImportPreview['counts'] | null>(null);
  const [previewBalance, setPreviewBalance] = useState<BalanceCheck | null>(null);
  const [manualBalance, setManualBalance] = useState<number>(0);
  const [manualCheck, setManualCheck] = useState<BalanceCheck | null>(null);
  const [done, setDone] = useState<{
    created: number;
    confirmed: number;
    linked: number;
    skipped: number;
    rules: number;
    newInitialDate: string | null;
    balanceCheck: BalanceCheck | null;
  } | null>(null);
  // Trazer também os itens de antes do começo da conta no app.
  const [extendStart, setExtendStart] = useState(false);
  // Recuar data inicial de caixinhas/contas de destino criadas depois da transferência.
  const [extendCounterpartStart, setExtendCounterpartStart] = useState(true);
  const [aiBatchId, setAiBatchId] = useState<string | null>(null);
  const [aiPolling, setAiPolling] = useState(false);
  const [creatingCatRow, setCreatingCatRow] = useState<number | null>(null);
  const [newCatName, setNewCatName] = useState('');
  const [newCatParentId, setNewCatParentId] = useState('');
  const [creatingPocketRow, setCreatingPocketRow] = useState<number | null>(null);
  const [newPocketName, setNewPocketName] = useState('');
  const [lineFilter, setLineFilter] = useState<
    'all' | 'uncategorized' | 'new' | 'matched' | 'duplicates'
  >('all');

  const normalizeCatName = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

  const createAndSelectCategory = async (
    lineIdx: number,
    rawName: string,
    kind: 'income' | 'expense',
    parentId?: string | null,
  ) => {
    const name = rawName.trim();
    if (!name) return;
    const norm = normalizeCatName(name);
    const resolvedParentId = parentId || null;
    const existing =
      (categories.data ?? []).find(
        (c) =>
          c.kind === kind &&
          !c.isSystem &&
          normalizeCatName(c.name) === norm &&
          (c.parentId ?? null) === resolvedParentId,
      ) ??
      (!resolvedParentId
        ? (categories.data ?? []).find(
            (c) => c.kind === kind && !c.isSystem && normalizeCatName(c.name) === norm,
          )
        : undefined);
    const parentCat = resolvedParentId
      ? (categories.data ?? []).find((c) => c.id === resolvedParentId)
      : undefined;
    try {
      const cat =
        existing ??
        (await categoryMutations.create.mutateAsync({
          name,
          kind,
          parentId: resolvedParentId,
        }));
      const displayName = parentCat ? `${parentCat.name} › ${cat.name}` : cat.name;
      setLines((cur) =>
        cur
          ? cur.map((line, idx) => {
              const sameSuggested =
                line.type === kind &&
                !line.chosenCategory &&
                line.aiSuggestion?.suggestedNewCategory &&
                normalizeCatName(line.aiSuggestion.suggestedNewCategory) === norm;
              if (idx === lineIdx || sameSuggested) {
                return {
                  ...line,
                  chosenCategory: cat.id,
                  saveRule: idx === lineIdx ? true : line.saveRule,
                  ...(line.aiSuggestion
                    ? {
                        aiSuggestion: {
                          ...line.aiSuggestion,
                          suggestedNewCategory: null,
                          suggestedParentCategory: null,
                        },
                      }
                    : {}),
                };
              }
              return line;
            })
          : cur,
      );
      setCreatingCatRow(null);
      setNewCatName('');
      setNewCatParentId('');
      toast({
        text: existing
          ? `${parentCat ? 'Subcategoria' : 'Categoria'} “${displayName}” selecionada.`
          : `${parentCat ? 'Subcategoria' : 'Categoria'} “${displayName}” criada e aplicada.`,
      });
    } catch (err) {
      toast({ text: errorText(err) });
    }
  };

  const target = targetValue || (accounts.data?.[0] ? `acc:${accounts.data[0].id}` : '');
  const isCard = target.startsWith('card:');
  const targetId = target.slice(target.indexOf(':') + 1);
  const account = !isCard ? accounts.data?.find((a) => a.id === targetId) : undefined;
  const card = isCard ? cards.data?.find((c) => c.id === targetId) : undefined;
  // Meses de fatura oferecidos: os últimos 12 meses + o mês vindo na URL (ex.: 2026-06) + opção livre.
  const months = useMemo(() => {
    if (!card) return [];
    const base = Array.from({ length: 12 }, (_, k) =>
      addYearMonths(card.currentInvoice.referenceMonth, -k),
    );
    const set = new Set(base);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(initialMonth)) set.add(initialMonth);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(invoiceMonth)) set.add(invoiceMonth);
    return [...set].sort((a, b) => b.localeCompare(a));
  }, [card, initialMonth, invoiceMonth]);
  const month = invoiceMonth || months[1] || months[0] || '';
  const targetBody = isCard ? { cardId: targetId, invoiceMonth: month } : { accountId: targetId };
  const reset = () => {
    setLines(null);
    setFile(null);
    setPreviewBalance(null);
    setManualCheck(null);
    setAiBatchId(null);
    setAiPolling(false);
    setCreatingPocketRow(null);
    setNewPocketName('');
    setLineFilter('all');
  };
  const cats = categories.data ?? [];
  const optionsFor = (type: 'income' | 'expense') =>
    cats.filter((c) => c.kind === type && !c.isSystem && !c.archived);
  const topLevelFor = (type: 'income' | 'expense') =>
    optionsFor(type)
      .filter((c) => !c.parentId)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const groupedOptionsFor = (type: 'income' | 'expense') => {
    const all = optionsFor(type);
    const parents = topLevelFor(type);
    const parentIds = new Set(parents.map((p) => p.id));
    const items: { id: string; label: string; indent: boolean; group?: string }[] = [];
    for (const p of parents) {
      items.push({ id: p.id, label: p.name, indent: false });
      const children = all
        .filter((c) => c.parentId === p.id)
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      for (const ch of children) {
        items.push({ id: ch.id, label: ch.name, indent: true, group: p.name });
      }
    }
    const orphans = all
      .filter((c) => c.parentId && !parentIds.has(c.parentId))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    for (const o of orphans) {
      items.push({ id: o.id, label: o.name, indent: false });
    }
    return items;
  };
  const findParentIdByName = (type: 'income' | 'expense', name?: string | null) => {
    if (!name) return '';
    const norm = normalizeCatName(name);
    return topLevelFor(type).find((c) => normalizeCatName(c.name) === norm)?.id ?? '';
  };
  const error = preview.error ?? commit.error ?? checkBalance.error;

  const runManualBalanceCheck = (amount: number, date = todayIn()) => {
    if (isCard || !targetId) return;
    checkBalance.mutate(
      { accountId: targetId, bankBalance: amount, date },
      {
        onSuccess: (res) => {
          setManualCheck(res);
          if (done) setDone((cur) => (cur ? { ...cur, balanceCheck: res } : cur));
        },
      },
    );
  };

  const load = (
    f: { name: string; content: string; format: 'ofx' | 'csv' | 'pdf' | 'image' },
    inv: boolean,
  ) => {
    setDone(null);
    setExtendStart(false);
    setPreviewBalance(null);
    setManualCheck(null);
    setAiBatchId(null);
    setAiPolling(false);
    preview.mutate(
      { ...targetBody, format: f.format, content: f.content, invert: inv },
      {
        onSuccess: (data) => {
          setCounts(data.counts);
          setPreviewBalance(data.balanceCheck ?? null);
          if (data.aiBatchId) {
            setAiBatchId(data.aiBatchId);
            setAiPolling(true);
          }
          setLines(
            data.rows.map((r) => {
              const isExternalBankIncome =
                r.type === 'income' &&
                r.classification?.kind === 'own_transfer' &&
                !r.classification.targetAccountId &&
                Boolean(r.classification.bankCode);
              const isOwnTransfer =
                !isCard &&
                !r.match &&
                (r.classification?.kind === 'reserve_move' ||
                  (r.classification?.kind === 'own_transfer' && !isExternalBankIncome));
              const invCand = !isCard && !r.match ? r.classification?.invoiceCandidate : null;
              const shifted = isCard && !r.match ? r.classification?.shiftedPlan : null;
              const detectedInst =
                isCard && !r.match && r.classification?.kind === 'card_installment'
                  ? r.classification.installment
                  : null;
              const installmentAction: Line['installmentAction'] = shifted
                ? 'replan'
                : detectedInst
                  ? 'create'
                  : 'none';
              let specialKind: Line['specialKind'] = '';
              if (!r.match && !isOwnTransfer && !invCand) {
                if (r.classification?.kind === 'reimbursement' && r.type === 'income') {
                  specialKind = 'reimbursement';
                } else if (r.classification?.kind === 'third_party_transit') {
                  specialKind = 'third_party';
                } else if (
                  !isCard &&
                  r.classification?.kind === 'loan_given' &&
                  r.type === 'expense'
                ) {
                  specialKind = 'loan_given';
                } else if (
                  !isCard &&
                  r.classification?.kind === 'loan_received' &&
                  r.type === 'income'
                ) {
                  specialKind = 'loan_received';
                }
              }
              return {
                ...r,
                // Item que casou com um lançamento já vem marcado: confirma ou liga, não duplica.
                // Na fatura do cartão, a linha de pagamento fica de fora; na conta, entra como técnica.
                selected: !r.duplicate && !r.beforeInitialDate && !(isCard && r.invoicePayment),
                chosenCategory: r.categoryId ?? '',
                saveRule: Boolean(r.historySuggestion?.suggestRule),
                treatAsTransfer: isOwnTransfer,
                transferAccountId: isOwnTransfer ? (r.classification?.targetAccountId ?? '') : '',
                linkInvoice: Boolean(invCand),
                invoiceCardId: invCand?.cardId ?? '',
                invoiceRefMonth: invCand?.referenceMonth ?? '',
                installmentAction,
                specialKind,
                reimbursesTransactionId: '',
              };
            }),
          );
        },
        onError: () => setLines(null),
      },
    );
  };

  useEffect(() => {
    if (!aiBatchId || !spaceId) return;
    let cancelled = false;
    let attempts = 0;
    const MAX_AI_POLL_ATTEMPTS = 100;
    const catById = new Map((categories.data ?? []).map((c) => [c.id, c]));
    const timer = window.setInterval(async () => {
      attempts += 1;
      if (attempts > MAX_AI_POLL_ATTEMPTS) {
        window.clearInterval(timer);
        setAiPolling(false);
        setAiBatchId(null);
        return;
      }
      try {
        const res = await api<AiImportBatchResponse>(
          spacePath(spaceId, `/import/suggestions/${aiBatchId}`),
        );
        if (cancelled) return;
        if (res.status === 'pending') return;
        window.clearInterval(timer);
        setAiPolling(false);
        setAiBatchId(null);
        if (res.status === 'done' && res.suggestions.length > 0) {
          const byKey = new Map(res.suggestions.map((s) => [s.importKey, s]));
          setLines((cur) =>
            cur
              ? cur.map((line) => {
                  const sug = byKey.get(line.importKey);
                  if (!sug) return line;
                  let nextSpecial = line.specialKind;
                  if (!line.match && !line.treatAsTransfer && !nextSpecial) {
                    if (sug.specialKind === 'reimbursement' && line.type === 'income') {
                      nextSpecial = 'reimbursement';
                    } else if (sug.specialKind === 'third_party_transit') {
                      nextSpecial = 'third_party';
                    } else if (
                      !isCard &&
                      sug.specialKind === 'loan_given' &&
                      line.type === 'expense'
                    ) {
                      nextSpecial = 'loan_given';
                    } else if (
                      !isCard &&
                      sug.specialKind === 'loan_received' &&
                      line.type === 'income'
                    ) {
                      nextSpecial = 'loan_received';
                    }
                  }
                  const suggestedCat = sug.categoryId ? catById.get(sug.categoryId) : undefined;
                  const safeSuggestedCatId =
                    suggestedCat && suggestedCat.kind === line.type ? sug.categoryId : '';
                  return {
                    ...line,
                    aiSuggestion: sug,
                    specialKind: nextSpecial,
                    // Só pré-seleciona se a pessoa ainda não escolheu categoria e o kind bater.
                    chosenCategory:
                      line.chosenCategory || (nextSpecial ? '' : (safeSuggestedCatId ?? '')),
                  };
                })
              : cur,
          );
        }
      } catch {
        if (!cancelled) {
          window.clearInterval(timer);
          setAiPolling(false);
          setAiBatchId(null);
        }
      }
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [aiBatchId, spaceId, isCard, categories.data]);

  const readBase64File = (f: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result ?? '');
        resolve(res.includes(',') ? res.slice(res.indexOf(',') + 1) : res);
      };
      reader.onerror = () => reject(reader.error ?? new Error('falha ao ler arquivo'));
      reader.readAsDataURL(f);
    });

  const resizeStatementImageToBase64 = (f: File) =>
    new Promise<string>((resolve, reject) => {
      const url = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('canvas indisponível'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve(dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('falha ao carregar imagem'));
      };
      img.src = url;
    });

  const pick = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f || !target) return;
    const isImage = /^image\//i.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name);
    const format: 'ofx' | 'csv' | 'pdf' | 'image' = isImage
      ? 'image'
      : /\.pdf$/i.test(f.name)
        ? 'pdf'
        : /\.(ofx|qfx)$/i.test(f.name)
          ? 'ofx'
          : 'csv';
    const content =
      format === 'pdf'
        ? await readBase64File(f)
        : format === 'image'
          ? await resizeStatementImageToBase64(f)
          : await readTextFile(f);
    const next = { name: f.name, content, format } as const;
    // Fatura em CSV ou PDF costuma trazer a compra como valor positivo.
    const inv = (format === 'csv' || format === 'pdf') && isCard ? true : false;
    setInvert(inv);
    setFile(next);
    load(next, inv);
    if (input.current) input.current.value = '';
  };

  const chosen = useMemo(() => (lines ?? []).filter((l) => l.selected), [lines]);
  const chosenExpenseKeys = useMemo(
    () => new Set(chosen.filter((l) => l.type === 'expense').map((l) => l.importKey)),
    [chosen],
  );
  const missingTransferTarget = useMemo(
    () => chosen.some((l) => !l.match && l.treatAsTransfer && !l.transferAccountId),
    [chosen],
  );
  const otherAccounts = useMemo(
    () =>
      (accounts.data ?? [])
        .filter((a) => a.id !== targetId)
        // Caixinhas da conta selecionada aparecem primeiro para `reserve_move`.
        .sort((a, b) => {
          const aPocket = a.parentAccountId === targetId ? 0 : 1;
          const bPocket = b.parentAccountId === targetId ? 0 : 1;
          return aPocket - bPocket;
        }),
    [accounts.data, targetId],
  );
  const earlierCounterparts = useMemo(() => {
    if (isCard) return [];
    const accById = new Map((accounts.data ?? []).map((a) => [a.id, a]));
    const map = new Map<string, { account: Account; earliestDate: string; count: number }>();
    for (const l of chosen) {
      if (l.match || !l.treatAsTransfer || !l.transferAccountId) continue;
      const dest = accById.get(l.transferAccountId);
      if (!dest || l.date >= dest.initialDate) continue;
      const cur = map.get(dest.id);
      if (!cur) {
        map.set(dest.id, { account: dest, earliestDate: l.date, count: 1 });
      } else {
        cur.count += 1;
        if (l.date < cur.earliestDate) cur.earliestDate = l.date;
      }
    }
    return [...map.values()];
  }, [accounts.data, chosen, isCard]);
  const reimbursementOptionsFor = (line: Line): SelectMenuOption[] => {
    const sameStatement = (lines ?? [])
      .filter(
        (ex) =>
          ex.selected &&
          ex.importKey !== line.importKey &&
          ex.type === 'expense' &&
          !ex.treatAsTransfer &&
          !ex.invoicePayment,
      )
      .sort((a, b) => {
        const aExact = a.amount === line.amount ? 0 : 1;
        const bExact = b.amount === line.amount ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        return b.date.localeCompare(a.date);
      });
    const opts: SelectMenuOption[] = [{ value: '', label: 'Não vincular a uma despesa' }];
    for (const ex of sameStatement) {
      opts.push({
        value: `import:${ex.importKey}`,
        label: ex.description,
        group: 'Neste mesmo extrato',
        subtitle: `${formatDate(ex.date)} · ${money(ex.amount, hidden)}`,
        ...(ex.amount === line.amount ? { badge: 'Mesmo valor' } : {}),
      });
    }
    for (const ex of recentExpenses) {
      opts.push({
        value: ex.id,
        label: ex.description,
        group: 'Já lançadas no app',
        subtitle: `${formatDate(ex.date)} · ${money(ex.amount, hidden)}`,
        ...(ex.amount === line.amount ? { badge: 'Mesmo valor' } : {}),
      });
    }
    return opts;
  };
  const totals = useMemo(() => {
    let inc = 0;
    let exp = 0;
    for (const l of chosen) {
      if (l.type === 'income') inc += l.amount;
      else exp += l.amount;
    }
    return { inc, exp };
  }, [chosen]);

  const createAndSelectPocket = async (lineIdx: number, lineDate: string, rawName: string) => {
    const name = rawName.trim();
    if (!name || !targetId || isCard) return;
    const today = todayIn();
    try {
      const created = await createAccount.mutateAsync({
        name,
        type: 'savings',
        parentAccountId: targetId,
        initialBalance: 0,
        initialDate: lineDate < today ? lineDate : today,
        includeInTotals: account?.includeInTotals ?? true,
        passThrough: false,
      });
      update(lineIdx, { transferAccountId: created.id });
      setCreatingPocketRow(null);
      setNewPocketName('');
      toast({ text: 'Caixinha criada e selecionada.' });
    } catch (err) {
      toast({ text: errorText(err) });
    }
  };

  const earlier = (lines ?? []).filter((l) => l.beforeInitialDate && !l.duplicate);
  const filterCounts = useMemo(() => {
    const all = lines ?? [];
    return {
      all: all.length,
      uncategorized: all.filter(
        (l) =>
          l.selected &&
          !l.match &&
          !l.treatAsTransfer &&
          !l.linkInvoice &&
          !l.specialKind &&
          !l.chosenCategory &&
          !l.invoicePayment,
      ).length,
      new: all.filter((l) => !l.duplicate && !l.match && (!l.beforeInitialDate || extendStart))
        .length,
      matched: all.filter((l) => Boolean(l.match)).length,
      duplicates: all.filter((l) => Boolean(l.duplicate)).length,
    };
  }, [lines, extendStart]);
  const visibleLines = useMemo(() => {
    const indexed = (lines ?? []).map((l, i) => ({ l, i }));
    if (lineFilter === 'uncategorized') {
      return indexed.filter(
        ({ l }) =>
          l.selected &&
          !l.match &&
          !l.treatAsTransfer &&
          !l.linkInvoice &&
          !l.specialKind &&
          !l.chosenCategory &&
          !l.invoicePayment,
      );
    }
    if (lineFilter === 'new') {
      return indexed.filter(
        ({ l }) => !l.duplicate && !l.match && (!l.beforeInitialDate || extendStart),
      );
    }
    if (lineFilter === 'matched') return indexed.filter(({ l }) => Boolean(l.match));
    if (lineFilter === 'duplicates') return indexed.filter(({ l }) => Boolean(l.duplicate));
    return indexed;
  }, [lines, lineFilter, extendStart]);
  const startOfAccount = isCard
    ? ''
    : (accounts.data?.find((a) => a.id === targetId)?.initialDate ?? '');
  const update = (i: number, patch: Partial<Line>) =>
    setLines((cur) => (cur ?? []).map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  const submit = () => {
    if (chosen.length === 0) return;
    commit.mutate(
      {
        ...targetBody,
        items: chosen.map((l) => ({
          date: l.date,
          type: l.type,
          amount: l.amount,
          description: l.description.slice(0, 300),
          importKey: l.importKey,
          categoryId: l.treatAsTransfer || l.specialKind ? null : l.chosenCategory || null,
          saveRule: !l.treatAsTransfer && !l.specialKind && l.saveRule && l.chosenCategory !== '',
          matchId: l.match?.id ?? null,
          transferAccountId:
            !l.match && l.treatAsTransfer && l.transferAccountId ? l.transferAccountId : null,
          invoicePaymentTarget:
            !l.match &&
            !l.treatAsTransfer &&
            !l.specialKind &&
            l.linkInvoice &&
            l.invoiceCardId &&
            l.invoiceRefMonth
              ? { cardId: l.invoiceCardId, referenceMonth: l.invoiceRefMonth }
              : null,
          specialAction:
            !l.match &&
            !l.treatAsTransfer &&
            !l.linkInvoice &&
            l.specialKind &&
            (!isCard || l.specialKind === 'reimbursement' || l.specialKind === 'third_party')
              ? (() => {
                  const ref = l.specialKind === 'reimbursement' ? l.reimbursesTransactionId : '';
                  const isSameImport = ref.startsWith('import:');
                  const refKey = isSameImport ? ref.slice('import:'.length) : '';
                  return {
                    kind: l.specialKind,
                    ...(isSameImport && refKey && chosenExpenseKeys.has(refKey)
                      ? { reimbursesImportKey: refKey }
                      : !isSameImport && ref
                        ? { reimbursesTransactionId: ref }
                        : {}),
                  };
                })()
              : null,
          installmentPlan:
            isCard && !l.match && l.installmentAction === 'create' && l.classification?.installment
              ? {
                  description: l.classification.installment.cleanDescription.slice(0, 120),
                  current: l.classification.installment.current,
                  total: l.classification.installment.total,
                }
              : null,
          replanPlan:
            isCard && !l.match && l.installmentAction === 'replan' && l.classification?.shiftedPlan
              ? {
                  planId: l.classification.shiftedPlan.planId,
                  number: l.classification.shiftedPlan.number,
                }
              : null,
        })),
        ...(isCard ? {} : { extendStart, extendCounterpartStart }),
        ...(!isCard && previewBalance
          ? { statementBalance: { amount: previewBalance.bankBalance, date: previewBalance.date } }
          : {}),
      },
      {
        onSuccess: (r) => {
          setDone({
            created: r.created,
            confirmed: r.confirmed,
            linked: r.linked,
            skipped: r.skipped,
            rules: r.rulesCreated,
            newInitialDate: r.newInitialDate,
            balanceCheck: r.balanceCheck ?? null,
          });
          setExtendStart(false);
          setLines(null);
          setFile(null);
          setPreviewBalance(null);
          setCreatingPocketRow(null);
          setNewPocketName('');
          setLineFilter('all');
          void queryClient.invalidateQueries({ queryKey: ['catch-up'] });
          toast({ text: 'Extrato importado.' });
        },
      },
    );
  };

  return (
    <>
      <PageHeader title="Importar extrato" back={returnTo || '/mais'} />
      <HowItWorks />
      <section className="card card--pad form">
        <div className="field">
          <label htmlFor="imp-account">Importar para</label>
          <SelectMenu
            id="imp-account"
            ariaLabel="Importar para"
            value={target}
            onChange={(val) => {
              setTargetValue(val);
              setInvoiceMonth('');
              reset();
            }}
            options={[
              ...(accounts.data ?? []).map((a) => ({
                value: `acc:${a.id}`,
                label: a.name,
                group: 'Extrato de conta',
                ...(a.parentAccountId ? { badge: 'Caixinha' } : {}),
              })),
              ...(cards.data ?? []).map((c) => ({
                value: `card:${c.id}`,
                label: c.name,
                group: 'Fatura de cartão',
              })),
            ]}
          />
        </div>
        {isCard && (
          <div className="field">
            <label htmlFor="imp-month">Fatura de</label>
            <div className="field-row">
              <SelectMenu
                id="imp-month"
                ariaLabel="Fatura de"
                value={month}
                onChange={(val) => {
                  setInvoiceMonth(val);
                  reset();
                }}
                options={months.map((m) => ({
                  value: m,
                  label: monthLabel(m),
                  ...(card && m === card.currentInvoice.referenceMonth ? { badge: 'Aberta' } : {}),
                }))}
              />
              <input
                type="month"
                className="input"
                aria-label="Outro mês de fatura"
                value={month}
                onChange={(e) => {
                  if (!e.target.value) return;
                  setInvoiceMonth(e.target.value);
                  reset();
                }}
              />
            </div>
            <span className="muted field-hint">
              Use o arquivo dessa fatura: tudo entra nela, mesmo parcelas de compras antigas. Para
              faturas mais antigas, escolha direto no campo de mês ao lado.
            </span>
          </div>
        )}
        <input
          ref={input}
          type="file"
          accept=".ofx,.qfx,.csv,.pdf,.png,.jpg,.jpeg,.webp,text/csv,application/x-ofx,application/pdf,image/*"
          hidden
          onChange={(e) => void pick(e.target.files)}
        />
        <button
          type="button"
          className="btn btn--primary"
          disabled={!target || preview.isPending}
          onClick={() => input.current?.click()}
        >
          <FileUp size={18} aria-hidden="true" />
          {preview.isPending ? 'Lendo arquivo…' : 'Escolher PDF, print/imagem, OFX ou CSV'}
        </button>
        {preview.isPending && (
          <AiLoadingBanner
            label="Lendo arquivo e extraindo lançamentos…"
            hint="Extratos em imagem ou PDF da Caixa podem levar alguns segundos."
          />
        )}
        <p className="muted">
          Aceita PDF (inclusive comprovantes em imagem da Caixa), print/foto do extrato, OFX ou CSV.
          Se o banco gera apenas 1 mês por arquivo, envie um período depois do outro — o app nunca
          duplica lançamentos já importados.
        </p>
        {(file?.format === 'csv' || file?.format === 'pdf') && (
          <label className="toggle">
            <input
              type="checkbox"
              checked={invert}
              onChange={(e) => {
                setInvert(e.target.checked);
                load(file, e.target.checked);
              }}
            />
            <span>
              <strong>Inverter os sinais</strong>
              <span className="muted">Marque se as saídas aparecem como valores positivos.</span>
            </span>
          </label>
        )}
      </section>

      {error && (
        <p className="alert alert--error" role="alert">
          {errorText(error)}
        </p>
      )}
      {done && (
        <section className="card card--pad stack" role="status">
          <h2>Importação concluída</h2>
          <ul className="legal__body">
            <li>{done.created} lançamentos novos</li>
            {done.confirmed > 0 && <li>{done.confirmed} previstos confirmados</li>}
            {done.linked > 0 && <li>{done.linked} que você já tinha lançado (não duplicados)</li>}
            {done.skipped > 0 && <li>{done.skipped} ignorados por já existirem</li>}
            {done.rules > 0 && <li>{done.rules} regras de categoria salvas</li>}
            {done.newInitialDate && (
              <li>
                A conta agora começa em {formatDate(done.newInitialDate)} (o saldo de hoje não
                mudou)
              </li>
            )}
          </ul>
          {!isCard && account && done.balanceCheck && (
            <BalanceCheckCard
              account={account}
              check={done.balanceCheck}
              mode="post"
              onRecheck={() =>
                done.balanceCheck &&
                runManualBalanceCheck(done.balanceCheck.bankBalance, done.balanceCheck.date)
              }
            />
          )}
          {!isCard && account && !done.balanceCheck && (
            <div className="form">
              <div className="field">
                <label htmlFor="imp-post-balance">
                  Quanto o app do banco mostra hoje? (opcional)
                </label>
                <div className="field-row">
                  <MoneyInput
                    id="imp-post-balance"
                    value={manualBalance}
                    onChange={setManualBalance}
                    allowNegative
                    replaceOnType
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={checkBalance.isPending}
                    onClick={() => runManualBalanceCheck(manualBalance)}
                  >
                    Conferir saldo
                  </button>
                </div>
              </div>
            </div>
          )}
          <div className="form-actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                reset();
                window.setTimeout(() => input.current?.click(), 50);
              }}
            >
              Importar outro mês / arquivo
            </button>
            {returnTo && (
              <button type="button" className="btn btn--primary" onClick={() => navigate(returnTo)}>
                Voltar para Colocar em dia
              </button>
            )}
          </div>
        </section>
      )}

      {lines && counts && (
        <section className="card card--pad stack" aria-labelledby="imp-preview">
          <h2 id="imp-preview">{file?.name}</h2>
          <p className="muted">
            {counts.total} itens no arquivo: {counts.ready - counts.matched}{' '}
            {counts.ready - counts.matched === 1 ? 'novo' : 'novos'}
            {counts.matched > 0 ? `, ${counts.matched} já existem no app (confirmar ou ligar)` : ''}
            {counts.exact > 0 ? `, ${counts.exact} já importados` : ''}
            {counts.possible > 0 ? `, ${counts.possible} parecem repetidos (desmarcados)` : ''}.
            Tudo entra como efetivado.
          </p>
          {!isCard && account && previewBalance && (
            <BalanceCheckCard account={account} check={previewBalance} mode="preview" />
          )}
          {!isCard && account && !previewBalance && (
            <details className="entry__more">
              <summary>Conferir com o saldo do banco (opcional)</summary>
              <div className="stack" style={{ marginTop: 8 }}>
                <div className="field">
                  <label htmlFor="imp-csv-balance">Quanto o app do banco mostra hoje?</label>
                  <div className="field-row">
                    <MoneyInput
                      id="imp-csv-balance"
                      value={manualBalance}
                      onChange={setManualBalance}
                      allowNegative
                      replaceOnType
                    />
                    <button
                      type="button"
                      className="btn"
                      disabled={checkBalance.isPending}
                      onClick={() => runManualBalanceCheck(manualBalance)}
                    >
                      Conferir
                    </button>
                  </div>
                </div>
                {manualCheck && (
                  <BalanceCheckCard
                    account={account}
                    check={manualCheck}
                    mode="post"
                    onRecheck={() =>
                      runManualBalanceCheck(manualCheck.bankBalance, manualCheck.date)
                    }
                  />
                )}
              </div>
            </details>
          )}
          {earlier.length > 0 && !isCard && (
            <div className="alert" role="status">
              <p>
                {earlier.length === 1 ? '1 item é' : `${earlier.length} itens são`} de antes de{' '}
                {formatDate(startOfAccount)}, quando esta conta começa no app.
                {extendStart
                  ? ' Vão entrar, e a conta passa a começar no item mais antigo. O saldo de hoje continua o mesmo.'
                  : ' Ficam de fora, a menos que você queira trazê-los.'}
              </p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const next = !extendStart;
                  setExtendStart(next);
                  setLines((cur) =>
                    (cur ?? []).map((l) =>
                      l.beforeInitialDate && !l.duplicate && !l.match
                        ? { ...l, selected: next }
                        : l,
                    ),
                  );
                }}
              >
                {extendStart ? 'Deixar de fora' : 'Trazer também'}
              </button>
            </div>
          )}
          {aiPolling && (
            <AiLoadingBanner
              compact
              label="Analisando descrições e sugerindo categorias…"
              hint="Você já pode revisar os itens enquanto isso."
            />
          )}
          <div className="chips" role="group" aria-label="Filtrar itens da prévia">
            {(
              [
                { id: 'all', label: `Todos (${filterCounts.all})` },
                { id: 'uncategorized', label: `Sem categoria (${filterCounts.uncategorized})` },
                { id: 'new', label: `Novos (${filterCounts.new})` },
                { id: 'matched', label: `Conciliados (${filterCounts.matched})` },
                { id: 'duplicates', label: `Duplicados (${filterCounts.duplicates})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                className="chip"
                aria-pressed={lineFilter === f.id}
                onClick={() => setLineFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          {visibleLines.length === 0 ? (
            <p className="muted">Nenhum item neste filtro.</p>
          ) : (
            <ul className="import-lines">
              {visibleLines.map(({ l, i }) => (
                <li
                  key={l.importKey}
                  className={
                    l.duplicate ||
                    (l.beforeInitialDate && !extendStart) ||
                    (isCard && l.invoicePayment)
                      ? 'import-line import-line--dim'
                      : 'import-line'
                  }
                >
                  <label className="toggle import-line__check">
                    <input
                      type="checkbox"
                      checked={l.selected}
                      disabled={
                        (l.beforeInitialDate && !extendStart) ||
                        (isCard && l.invoicePayment) ||
                        l.duplicate === 'exact'
                      }
                      aria-label={`Importar ${l.description}`}
                      onChange={(e) => update(i, { selected: e.target.checked })}
                    />
                    <span>
                      <strong>{l.description}</strong>
                      <span className="muted">
                        {formatDate(l.date)}
                        {l.duplicate ? ` · ${DUP_TEXT[l.duplicate]}` : ''}
                        {l.beforeInitialDate && !extendStart
                          ? ' · antes do começo da conta no app'
                          : ''}
                        {l.invoicePayment
                          ? isCard
                            ? ' · pagamento da fatura (já sai da conta)'
                            : ' · pagamento de fatura (fora dos relatórios)'
                          : ''}
                      </span>
                      {l.match && !l.beforeInitialDate && (
                        <span className="import-line__match">{matchText(l, hidden)}</span>
                      )}
                      {!l.match &&
                        l.classification &&
                        l.classification.kind !== 'regular' &&
                        l.classification.reason && (
                          <span className="import-line__match">{l.classification.reason}</span>
                        )}
                      {!l.match && l.historySuggestion && (
                        <span className="import-line__match">
                          Parecido com “{l.historySuggestion.matchedDescription}” (
                          {l.historySuggestion.categoryName})
                        </span>
                      )}
                      {!l.match && l.aiSuggestion && (
                        <span className="import-line__match">
                          <strong>Sugestão da IA</strong>
                          {l.aiSuggestion.categoryName
                            ? ` · ${l.aiSuggestion.categoryName}`
                            : l.aiSuggestion.suggestedNewCategory
                              ? l.aiSuggestion.suggestedParentCategory
                                ? ` · nova subcategoria “${l.aiSuggestion.suggestedParentCategory} › ${l.aiSuggestion.suggestedNewCategory}”`
                                : ` · nova categoria “${l.aiSuggestion.suggestedNewCategory}”`
                              : ''}
                          {l.aiSuggestion.reason ? ` — ${l.aiSuggestion.reason}` : ''}
                        </span>
                      )}
                    </span>
                  </label>
                  <span className={`num ${l.type === 'income' ? 'income' : 'expense'}`}>
                    {money(l.type === 'income' ? l.amount : -l.amount, hidden)}
                  </span>
                  {l.selected && l.match && (
                    <div className="import-line__cat">
                      <button
                        type="button"
                        className="btn btn--ghost"
                        onClick={() => update(i, { match: null })}
                      >
                        Não é o mesmo: lançar como novo
                      </button>
                    </div>
                  )}
                  {l.selected && !l.match && l.treatAsTransfer && !isCard && (
                    <div className="import-line__cat stack">
                      <SelectMenu
                        compact
                        ariaLabel={`Conta da transferência de ${l.description}`}
                        title={
                          l.classification?.kind === 'reserve_move'
                            ? 'Escolher caixinha ou conta'
                            : 'Escolher conta da transferência'
                        }
                        value={l.transferAccountId}
                        onChange={(val) => update(i, { transferAccountId: val })}
                        placeholder={
                          l.classification?.kind === 'reserve_move'
                            ? l.type === 'expense'
                              ? 'Guardar em qual caixinha?'
                              : 'Resgatar de qual caixinha?'
                            : l.type === 'expense'
                              ? 'Transferência para qual conta?'
                              : 'Transferência de qual conta?'
                        }
                        options={[
                          {
                            value: '',
                            label:
                              l.classification?.kind === 'reserve_move'
                                ? l.type === 'expense'
                                  ? 'Guardar em qual caixinha?'
                                  : 'Resgatar de qual caixinha?'
                                : l.type === 'expense'
                                  ? 'Transferência para qual conta?'
                                  : 'Transferência de qual conta?',
                          },
                          ...otherAccounts.map((a) => ({
                            value: a.id,
                            label: a.name,
                            group:
                              a.parentAccountId === targetId
                                ? 'Caixinhas desta conta'
                                : 'Outras contas',
                            ...(a.parentAccountId === targetId ? { badge: 'Caixinha' } : {}),
                            ...(a.initialDate > l.date
                              ? {
                                  subtitle: `Início ${formatDate(a.initialDate)} (será ajustado ao importar)`,
                                }
                              : {}),
                          })),
                        ]}
                      />
                      <div className="form-actions">
                        {!l.transferAccountId &&
                          (l.classification?.kind === 'reserve_move' ? (
                            <button
                              type="button"
                              className="btn btn--ghost"
                              onClick={() => {
                                setCreatingPocketRow(i);
                                setNewPocketName('');
                              }}
                            >
                              <Plus size={14} aria-hidden="true" />
                              Nova caixinha
                            </button>
                          ) : (
                            <Link to="/contas/nova" className="btn btn--ghost">
                              Cadastrar conta
                            </Link>
                          ))}
                        <button
                          type="button"
                          className="btn btn--ghost"
                          onClick={() => {
                            if (creatingPocketRow === i) {
                              setCreatingPocketRow(null);
                              setNewPocketName('');
                            }
                            update(i, { treatAsTransfer: false, transferAccountId: '' });
                          }}
                        >
                          Tratar como {l.type === 'expense' ? 'despesa' : 'receita'}
                        </button>
                      </div>
                      {creatingPocketRow === i && (
                        <div className="import-new-cat">
                          <input
                            type="text"
                            className="input"
                            placeholder="Nome da caixinha (ex.: Reserva)"
                            maxLength={60}
                            value={newPocketName}
                            onChange={(e) => setNewPocketName(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn--primary"
                            disabled={createAccount.isPending || !newPocketName.trim()}
                            onClick={() => void createAndSelectPocket(i, l.date, newPocketName)}
                          >
                            <Plus size={14} aria-hidden="true" />
                            {createAccount.isPending ? 'Criando…' : 'Criar caixinha'}
                          </button>
                          <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() => {
                              setCreatingPocketRow(null);
                              setNewPocketName('');
                            }}
                          >
                            Cancelar
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {l.selected &&
                    !l.match &&
                    !l.treatAsTransfer &&
                    !isCard &&
                    l.invoicePayment &&
                    (cards.data?.length ?? 0) > 0 && (
                      <div className="import-line__cat stack">
                        <label className="toggle">
                          <input
                            type="checkbox"
                            checked={l.linkInvoice}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              const fallbackCard = cards.data?.[0];
                              update(i, {
                                linkInvoice: checked,
                                invoiceCardId:
                                  l.invoiceCardId || (checked ? (fallbackCard?.id ?? '') : ''),
                                invoiceRefMonth:
                                  l.invoiceRefMonth ||
                                  (checked
                                    ? (fallbackCard?.invoiceToPay.referenceMonth ?? '')
                                    : ''),
                              });
                            }}
                          />
                          <span>
                            <strong>Dar baixa na fatura do cartão</strong>
                            {l.linkInvoice && l.classification?.invoiceCandidate && (
                              <span className="muted">
                                {' '}
                                (sugerido: {l.classification.invoiceCandidate.cardName} ·{' '}
                                {monthLabel(l.classification.invoiceCandidate.referenceMonth)})
                              </span>
                            )}
                          </span>
                        </label>
                        {l.linkInvoice && (
                          <div className="field-row">
                            <SelectMenu
                              compact
                              ariaLabel={`Cartão da fatura de ${l.description}`}
                              value={l.invoiceCardId}
                              onChange={(val) => {
                                const nextCard = cards.data?.find((c) => c.id === val);
                                update(i, {
                                  invoiceCardId: val,
                                  invoiceRefMonth:
                                    nextCard?.invoiceToPay.referenceMonth ?? l.invoiceRefMonth,
                                });
                              }}
                              placeholder="Escolha o cartão"
                              options={[
                                { value: '', label: 'Escolha o cartão' },
                                ...(cards.data ?? []).map((c) => ({
                                  value: c.id,
                                  label: c.name,
                                })),
                              ]}
                            />
                            <input
                              type="month"
                              className="input"
                              aria-label={`Mês da fatura de ${l.description}`}
                              value={l.invoiceRefMonth}
                              onChange={(e) => update(i, { invoiceRefMonth: e.target.value })}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  {l.selected && !l.match && isCard && l.classification?.shiftedPlan && (
                    <div className="import-line__cat stack">
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked={l.installmentAction === 'replan'}
                          onChange={(e) =>
                            update(i, {
                              installmentAction: e.target.checked ? 'replan' : 'none',
                            })
                          }
                        />
                        <span>
                          <strong>
                            Corrigir posição do parcelamento &ldquo;
                            {l.classification.shiftedPlan.planDescription}&rdquo;
                          </strong>
                          <span className="muted">
                            {' '}
                            (mover parcela {l.classification.shiftedPlan.number} de{' '}
                            {monthLabel(l.classification.shiftedPlan.fromMonth)} para{' '}
                            {monthLabel(month)})
                          </span>
                        </span>
                      </label>
                    </div>
                  )}
                  {l.selected &&
                    !l.match &&
                    isCard &&
                    !l.classification?.shiftedPlan &&
                    l.classification?.installment && (
                      <div className="import-line__cat stack">
                        <label className="toggle">
                          <input
                            type="checkbox"
                            checked={l.installmentAction === 'create'}
                            onChange={(e) =>
                              update(i, {
                                installmentAction: e.target.checked ? 'create' : 'none',
                              })
                            }
                          />
                          <span>
                            <strong>
                              Criar parcelamento: {l.classification.installment.current} de{' '}
                              {l.classification.installment.total} em {monthLabel(month)}
                            </strong>
                            <span className="muted">
                              {' '}
                              ({money(l.amount, hidden)} cada · “
                              {l.classification.installment.cleanDescription}”)
                            </span>
                          </span>
                        </label>
                      </div>
                    )}
                  {l.selected &&
                    !l.match &&
                    (!l.treatAsTransfer || isCard) &&
                    !l.linkInvoice &&
                    l.installmentAction !== 'replan' && (
                      <div className="import-line__cat">
                        {l.specialKind ? (
                          <div className="form-actions" style={{ alignItems: 'center' }}>
                            <span className="muted">
                              Categoria técnica aplicada automaticamente (
                              {l.specialKind === 'third_party'
                                ? 'Valor de terceiro'
                                : l.specialKind === 'reimbursement'
                                  ? 'Reembolso'
                                  : l.specialKind === 'loan_given'
                                    ? 'Empréstimo concedido'
                                    : 'Empréstimo recebido'}
                              ).
                            </span>
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              onClick={() =>
                                update(i, {
                                  specialKind: '',
                                  reimbursesTransactionId: '',
                                })
                              }
                            >
                              Voltar para categoria comum
                            </button>
                          </div>
                        ) : (
                          <>
                            {!l.chosenCategory &&
                              l.aiSuggestion?.suggestedNewCategory &&
                              (() => {
                                const suggestedName = l.aiSuggestion.suggestedNewCategory;
                                const suggestedParentName =
                                  l.aiSuggestion.suggestedParentCategory ?? null;
                                const suggestedParentId = findParentIdByName(
                                  l.type,
                                  suggestedParentName,
                                );
                                const isSub = Boolean(suggestedParentId && suggestedParentName);
                                return (
                                  <button
                                    type="button"
                                    className="btn btn--ghost import-suggest-cat-btn"
                                    disabled={categoryMutations.create.isPending}
                                    onClick={() =>
                                      void createAndSelectCategory(
                                        i,
                                        suggestedName,
                                        l.type,
                                        suggestedParentId || null,
                                      )
                                    }
                                  >
                                    <Sparkles size={14} aria-hidden="true" />
                                    {isSub
                                      ? `Criar subcategoria “${suggestedParentName} › ${suggestedName}”`
                                      : `Criar categoria “${suggestedName}”`}
                                  </button>
                                );
                              })()}
                            <SelectMenu
                              compact
                              searchable
                              ariaLabel={`Categoria de ${l.description}`}
                              title="Categoria"
                              value={l.chosenCategory}
                              onChange={(val) => {
                                if (val === '__special__:third_party') {
                                  update(i, {
                                    specialKind: 'third_party',
                                    chosenCategory: '',
                                    reimbursesTransactionId: '',
                                    saveRule: false,
                                  });
                                  return;
                                }
                                if (val === '__special__:reimbursement') {
                                  update(i, {
                                    specialKind: 'reimbursement',
                                    chosenCategory: '',
                                    saveRule: false,
                                  });
                                  return;
                                }
                                if (val === '__new__') {
                                  setCreatingCatRow(i);
                                  setNewCatName(l.aiSuggestion?.suggestedNewCategory ?? '');
                                  setNewCatParentId(
                                    findParentIdByName(
                                      l.type,
                                      l.aiSuggestion?.suggestedParentCategory,
                                    ),
                                  );
                                  return;
                                }
                                update(i, { chosenCategory: val, saveRule: false });
                              }}
                              options={[
                                ...(!isCard && l.invoicePayment && l.categoryId
                                  ? [
                                      {
                                        value: l.categoryId,
                                        label: 'Pagamento de fatura (técnica)',
                                      },
                                    ]
                                  : []),
                                { value: '', label: 'Sem categoria' },
                                ...(!l.invoicePayment
                                  ? [
                                      {
                                        value: '__special__:third_party',
                                        label: 'Valor de terceiro',
                                        group: 'Especiais (fora do resultado)',
                                        subtitle: 'Compra ou repasse para outra pessoa',
                                      },
                                      ...(l.type === 'income'
                                        ? [
                                            {
                                              value: '__special__:reimbursement',
                                              label: 'Reembolso',
                                              group: 'Especiais (fora do resultado)',
                                              subtitle: 'Devolução que abate da despesa original',
                                            },
                                          ]
                                        : []),
                                    ]
                                  : []),
                                ...groupedOptionsFor(l.type).map((c) => ({
                                  value: c.id,
                                  label: c.label,
                                  indent: c.indent,
                                  ...(c.indent && c.group ? { subtitle: c.group } : {}),
                                })),
                                ...(!l.invoicePayment
                                  ? [
                                      {
                                        value: '__new__',
                                        label: '+ Criar nova categoria…',
                                        accent: true,
                                      },
                                    ]
                                  : []),
                              ]}
                            />
                            {creatingCatRow === i && (
                              <div className="import-new-cat">
                                <SelectMenu
                                  compact
                                  ariaLabel="Categoria principal (opcional)"
                                  value={newCatParentId}
                                  onChange={(val) => setNewCatParentId(val)}
                                  options={[
                                    { value: '', label: 'Categoria principal (sem pai)' },
                                    ...topLevelFor(l.type).map((p) => ({
                                      value: p.id,
                                      label: p.name,
                                      subtitle: `Subcategoria de ${p.name}`,
                                    })),
                                  ]}
                                />
                                <input
                                  type="text"
                                  className="input"
                                  placeholder={
                                    newCatParentId
                                      ? 'Nome da nova subcategoria'
                                      : 'Nome da nova categoria'
                                  }
                                  maxLength={40}
                                  value={newCatName}
                                  onChange={(e) => setNewCatName(e.target.value)}
                                />
                                <button
                                  type="button"
                                  className="btn btn--primary"
                                  disabled={
                                    categoryMutations.create.isPending || !newCatName.trim()
                                  }
                                  onClick={() =>
                                    void createAndSelectCategory(
                                      i,
                                      newCatName,
                                      l.type,
                                      newCatParentId || null,
                                    )
                                  }
                                >
                                  <Plus size={14} aria-hidden="true" />
                                  Criar
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--ghost"
                                  onClick={() => {
                                    setCreatingCatRow(null);
                                    setNewCatName('');
                                    setNewCatParentId('');
                                  }}
                                >
                                  Cancelar
                                </button>
                              </div>
                            )}
                            {l.chosenCategory !== '' &&
                              suggestRulePattern(l.description).length >= 2 &&
                              (l.chosenCategory !== (l.categoryId ?? '') ||
                                Boolean(l.historySuggestion)) && (
                                <label className="toggle">
                                  <input
                                    type="checkbox"
                                    checked={l.saveRule}
                                    onChange={(e) => update(i, { saveRule: e.target.checked })}
                                  />
                                  <span className="muted">
                                    {l.historySuggestion?.suggestRule &&
                                    l.chosenCategory === l.historySuggestion.categoryId
                                      ? `Você já usou esta categoria ${l.historySuggestion.matchCount}x — lembrar para “${suggestRulePattern(l.description)}”`
                                      : `Lembrar para “${suggestRulePattern(l.description)}”`}
                                  </span>
                                </label>
                              )}
                          </>
                        )}
                        {!l.invoicePayment && (
                          <div className="field">
                            <SelectMenu
                              compact
                              ariaLabel={`Natureza de ${l.description}`}
                              title="Natureza do lançamento"
                              value={l.specialKind}
                              onChange={(val) => {
                                const next = val as Line['specialKind'];
                                update(i, {
                                  specialKind: next,
                                  saveRule: false,
                                  ...(next ? { chosenCategory: '' } : {}),
                                  ...(next !== 'reimbursement'
                                    ? { reimbursesTransactionId: '' }
                                    : {}),
                                });
                              }}
                              options={[
                                {
                                  value: '',
                                  label: isCard
                                    ? l.type === 'income'
                                      ? 'Estorno / crédito comum'
                                      : 'Compra comum'
                                    : l.type === 'income'
                                      ? 'Receita comum'
                                      : 'Despesa comum',
                                },
                                ...(l.type === 'income'
                                  ? [
                                      {
                                        value: 'reimbursement',
                                        label: 'Reembolso',
                                        subtitle: 'Abate da despesa original',
                                      },
                                    ]
                                  : []),
                                {
                                  value: 'third_party',
                                  label: 'Valor de terceiro',
                                  subtitle: isCard
                                    ? 'Compra para outra pessoa (separada na fatura)'
                                    : 'Dinheiro em trânsito (não conta no resultado)',
                                },
                                ...(!isCard && l.type === 'expense'
                                  ? [
                                      {
                                        value: 'loan_given',
                                        label: 'Empréstimo concedido',
                                        subtitle: 'Valor a receber de alguém',
                                      },
                                    ]
                                  : []),
                                ...(!isCard && l.type === 'income'
                                  ? [
                                      {
                                        value: 'loan_received',
                                        label: 'Empréstimo recebido',
                                        subtitle: 'Obrigação a pagar depois',
                                      },
                                    ]
                                  : []),
                              ]}
                            />
                            {l.specialKind === 'reimbursement' &&
                              (() => {
                                const opts = reimbursementOptionsFor(l);
                                if (opts.length <= 1) return null;
                                return (
                                  <SelectMenu
                                    compact
                                    searchable
                                    ariaLabel={`Despesa reembolsada por ${l.description}`}
                                    title="Vincular à despesa reembolsada"
                                    searchPlaceholder="Buscar despesa ou valor…"
                                    placeholder="Vincular à despesa (opcional)"
                                    value={l.reimbursesTransactionId}
                                    onChange={(val) => update(i, { reimbursesTransactionId: val })}
                                    options={opts}
                                  />
                                );
                              })()}
                          </div>
                        )}
                        {!isCard && !l.invoicePayment && otherAccounts.length > 0 && (
                          <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() =>
                              update(i, {
                                treatAsTransfer: true,
                                transferAccountId:
                                  l.classification?.targetAccountId ?? otherAccounts[0]?.id ?? '',
                                saveRule: false,
                              })
                            }
                          >
                            É transferência entre minhas contas
                          </button>
                        )}
                      </div>
                    )}
                </li>
              ))}
            </ul>
          )}
          <div className="stack">
            {earlierCounterparts.length > 0 && (
              <div className="alert stack" role="status">
                <p>
                  {earlierCounterparts.length === 1
                    ? `A conta/caixinha ${earlierCounterparts[0]?.account.name} começa em ${formatDate(earlierCounterparts[0]?.account.initialDate ?? '')}, depois da transferência de ${formatDate(earlierCounterparts[0]?.earliestDate ?? '')}.`
                    : `${earlierCounterparts.length} contas/caixinhas de destino começam depois de transferências selecionadas.`}
                </p>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={extendCounterpartStart}
                    onChange={(e) => setExtendCounterpartStart(e.target.checked)}
                  />
                  <span>
                    Ajustar automaticamente a data inicial (
                    {earlierCounterparts
                      .map((c) => `${c.account.name} → ${formatDate(c.earliestDate)}`)
                      .join(', ')}
                    ). Caixinhas vazias mantêm saldo inicial R$ 0,00 para somar os depósitos; contas
                    já usadas preservam o saldo atual.
                  </span>
                </label>
              </div>
            )}
            <span className="muted">
              {chosen.length} {chosen.length === 1 ? 'selecionado' : 'selecionados'} · entradas{' '}
              {money(totals.inc, hidden)} · saídas {money(totals.exp, hidden)}
            </span>
            {missingTransferTarget && (
              <p className="muted expense" role="status">
                Escolha a conta de destino/origem nas transferências marcadas ou clique em
                &quot;Tratar como despesa/receita&quot;.
              </p>
            )}
            {earlierCounterparts.length > 0 && !extendCounterpartStart && (
              <p className="muted expense" role="status">
                Marque o ajuste automático da data inicial acima ou altere a data da caixinha antes
                de importar.
              </p>
            )}
            <button
              type="button"
              className="btn btn--primary btn--block"
              disabled={
                chosen.length === 0 ||
                missingTransferTarget ||
                (earlierCounterparts.length > 0 && !extendCounterpartStart) ||
                commit.isPending
              }
              onClick={submit}
            >
              {commit.isPending ? 'Importando…' : `Importar ${chosen.length}`}
            </button>
          </div>
        </section>
      )}
      <Rules />
    </>
  );
}
