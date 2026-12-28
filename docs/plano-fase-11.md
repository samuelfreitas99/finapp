# Plano das Fases 11 a 16: confiabilidade, "colocar em dia", importação inteligente e IA local

Escrito em 28/12/2026 (Claude Opus), a partir das anotações do Samuel (04 e 07/11/2026) e de um diagnóstico do código **e dos dados reais de produção** (consultas só de leitura). O app ficou ~2 meses sem uso: a última movimentação efetivada é de 07/11/2026.

**Para a IA que vai executar (Sonnet etc.)**: siga a ordem das fases. Cada tarefa tem *o quê*, *onde*, *critério de aceite* e *testes*. Uma tarefa por branch/PR, `pnpm lint && pnpm typecheck && pnpm test` antes de concluir, marque `[x]` no `roadmap.md` e atualize RN/MD/DS/ADR no mesmo PR quando a regra mudar. Regras inegociáveis do `AGENTS.md` continuam valendo (centavos, core puro, `space_id`, `deleted_at`, Zod, migração nova nunca editada).

---

## 0. Respostas diretas às perguntas do Samuel

| Pergunta | Resposta curta | Onde resolve |
|---|---|---|
| Clicar numa transação/dívida/categoria leva à tela certa? | **Não.** Tudo abre a edição do lançamento. Parcela de dívida deveria abrir a dívida; item de fatura, a fatura; parcela, o parcelamento; categoria no relatório, os lançamentos dela. | 11.8 |
| Relatórios e Planejamento calculam certo? | **Não totalmente.** Há 4 erros reais (abaixo, seção 1). O mais grave: parcelas e assinaturas no cartão ficam "previstas" para sempre e **somem dos relatórios e orçamentos**. | 11.1–11.4 |
| Pagamento de fatura no extrato da conta já paga a fatura? | **Não.** Vira despesa comum (conta em dobro: a compra no cartão + o pagamento) e a fatura continua "vencida". | 11.5, 12.3 |
| Cofrinho dentro das contas | Hoje meta é só "no papel". Vamos criar **caixinhas dentro da conta** (como Nubank/Mercado Pago), com guardar/resgatar e reconhecimento no extrato. | 13.1 |
| Criar parcelamentos ao importar fatura do cartão | Hoje "Parcela 5/6" entra como compra solta e a 6/6 não aparece na próxima fatura. Vamos reconhecer e criar/ligar o parcelamento. | 12.4 |
| Início mostra os dados certos? Deveria mostrar mais? | O "Previsto fim do mês" do Início **ignora as faturas** e o Planejamento não; dá números diferentes. Vamos unificar e acrescentar "Precisa da sua atenção", gastos por categoria e menor saldo previsto. | 11.2, 14.1 |
| Planejamento: projeções certas? | Lógica de soma certa, mas **entradas erradas**: soma previstos vencidos que talvez já foram pagos fora do app, faturas antigas que já foram pagas no banco, ignora transferências para contas fora dos totais (ex.: Caixa) e não estima o gasto do dia a dia no cartão. | 11.3, 11.4, 14.3 |
| Risco de divergência ou conflito? | Sim, lista completa na seção 1. | Fase 11 |
| IA? Local ou online? | **Local** (Ollama no próprio servidor, CPU), opcional e desligável, **depois** de um motor sem IA que já resolve a maior parte (regras + histórico). Online só se você quiser e ligar explicitamente. | Fase 15 |
| Juros de obra: Nubank → Caixa → débito automático dia 10. O app entende? | Hoje não. Vai entender: a importação reconhece a transferência para a sua própria conta (pelo seu nome/CPF e pelo código do banco), o débito na Caixa paga a parcela da dívida, e o app avisa antes se faltar dinheiro na Caixa, com um toque para transferir. | 12.1, 12.2, 13.2, 13.3 |
| Mesma coisa com fatura via Mercado Pago | Igual: transferência Nubank → MP reconhecida + pagamento da fatura no extrato do MP liga na fatura certa. | 12.2, 12.3 |
| Parcelas "em atraso" que já foram pagas (Mercado Pago) e colher de silicone "atrasada" sem a fatura ter vencido | **Bug identificado** (são dois problemas, seção 1.1 e 1.6). Corrigido em 11.1 e 11.9. | 11.1, 11.9, 16 |
| Dá para editar parcelamento? | Deve dar: descrição, categoria, valor das futuras e **"a parcela N está na fatura de MÊS"** (corrige o deslocamento de um mês). | 11.9 |
| Parcelamentos e atrasados mais organizados, por mês e com filtros | Tela "Compromissos" por mês com filtros, e Parcelamentos com filtros. | 14.2 |
| Tela de cartões: não pagar a fatura errada | Abrir sempre na fatura que importa (a mais antiga não paga), linha do tempo das faturas e aviso ao pagar uma mais nova com outra antiga em aberto. | 11.6, 11.7 |
| Extrato com saldo diferente do app | Comparar saldo do banco x app na data do extrato, explicar a diferença (até achar o lançamento exato que falta/sobra) e só no fim oferecer ajuste. | 12.5 |
| Ficou 2 meses parado | Assistente **"Colocar em dia"** que guia conta por conta, cartão por cartão e resolve os previstos vencidos em lote. | 12.6 |

---

## 1. Diagnóstico (o que está errado hoje, com evidência)

### 1.1 Itens de cartão ficam "previstos" para sempre (CRÍTICO)
- `POST /installment-plans` (`apps/api/src/modules/installments/routes.ts`) cria a parcela no cartão como `settled` só se `date <= hoje` **no momento do cadastro**; as futuras nascem `planned` e **nada as efetiva depois**. O mesmo vale para recorrências no cartão (`recurrences/service.ts`, linha ~118). O único job que efetiva itens de cartão é `settleDueCardInstallments` (`jobs/debts.ts`), e só para parcelas de **dívida**.
- Consequências:
  - `dashboard` conta como "lançamento previsto já venceu" e "Venceu" em Próximos vencimentos: a "Colher Silicone Vó (2/4)" tem `date = 2026-10-28` (aniversário da compra), mas está na fatura de **novembro** (vence 28/11). Em 07/11 o Início já dizia que estava vencida. **É exatamente o caso relatado.**
  - Relatórios e orçamentos usam só `settled` (`budgets/service.ts` `totalsByMonth`) → **parcelas e assinaturas no cartão não entram nos gastos** depois do cadastro. Em produção há 21 previstos com data passada; 7 são itens de cartão.
- Dado real: Colher Silicone (2/4) `planned` 2026-10-28 fatura 2026-11; Compras (3/9) e Parafusadeira (3/6) `planned` 2026-11-05 fatura 2026-12; iPhone (7/12) `planned` 2026-11-05 fatura 2026-11.

### 1.2 "Previsto fim do mês" do Início ≠ Planejamento
- Início: `balancesFor(...).forecast` = saldo + previstos **de conta** até o fim do mês. Não inclui faturas a pagar (o pagamento da fatura não é um lançamento previsto, embora a RN 4 diga que seria).
- Planejamento: `/projection` inclui o restante de cada fatura no vencimento.
- "A pagar no mês" do Início soma `expense.planned` por **data**, incluindo parcelas de cartão pela data da compra e sem faturas. Mistura conceitos.

### 1.3 Projeção com entradas velhas
- Despesas previstas vencidas entram todas no 1º mês (regra conservadora); depois de 2 meses parado, isso inclui contas que foram pagas fora do app → projeção pessimista demais. Receitas vencidas são descartadas (assimetria).
- Faturas antigas sem pagamento registrado entram no 1º mês: Nubank 2026-06 (R$ 240, item fantasma, ver 1.7), Nubank 2026-11 (R$ 475,72), Mercado Pago 2026-12 (R$ 43,46) — provavelmente todas pagas de verdade no banco.

### 1.4 Projeção ignora transferências para contas fora dos totais
- Caixa e PagBank estão com `include_in_totals = false`. Transferências são ignoradas na projeção; se a parcela da obra sai da Caixa (realidade), o dinheiro que sai do Nubank para a Caixa não aparece. Hoje a dívida está cadastrada como paga pelo **Nubank** (não é a realidade).

### 1.5 Pagamento de fatura e transferência para si mesmo, no extrato da conta, viram receita/despesa
- `import/routes.ts` só detecta `isInvoicePaymentLine` em importação **de cartão**. Em extrato de conta, "Pagamento de fatura" vira despesa comum (conta em dobro nos relatórios) e a fatura não fica paga.
- Dado real: "Transferência recebida pelo Pix - SAMUEL FREITAS ABREU - PAGSEGURO" (03/10, R$ 100) foi importada como **receita sem categoria** (deveria ser transferência PagBank → Nubank).

### 1.6 Parcelamento "já estou pagando" deslocado um mês (Mercado Pago)
- Os planos "Parafusadeira" e "Compras" foram cadastrados em **05/10/2026, que é o dia do fechamento** do Mercado Pago (fecha 5, `closing_day_goes_to_next = true`). Para o app, a "fatura aberta" naquele dia já era a de **novembro**; no banco, a parcela 2 estava na de **outubro**. Resultado: tudo ficou um mês atrasado (o banco diz parcela 3 paga, o app diz que a 3 está na fatura de dezembro).
- Causa de fundo: o formulário pergunta "qual parcela vem na fatura aberta" e calcula a data da compra para trás. Isso é ambíguo perto do fechamento. Correção: perguntar a **fatura explicitamente** (mês + vencimento) e ancorar nela (11.9).
- Sinal de que o cadastro foi difícil: 7 planos cancelados repetidos ("Terceiros", "Despesa", "iPhone"...).

### 1.7 Fatura fantasma de junho/2026 no Nubank
- Fatura 2026-06 `overdue` com um item só: "Dsscomercial - Parcela 6/12", R$ 240, data 2026-05-21. É quase certamente a mesma parcela do "Iphone Tia Sharliene" (R$ 240) que entrou numa fatura errada. Polui Cartões, limite e projeção.

### 1.8 Parcela solta na importação de fatura
- "Pg *Newyorkperfum Byne - Parcela 5/6" (fatura Nubank 2026-10) entrou como compra solta: a 6/6 nunca apareceu na projeção da fatura seguinte.

### 1.9 Navegação
- Próximos vencimentos, Lançamentos e itens da fatura levam sempre a `/lancamentos/:id` (edição). Só parcela de parcelamento tem botão para o plano. Relatórios por categoria e detalhe do mês no Planejamento não levam a lugar nenhum.

### 1.10 Cartões
- A tela abre na fatura **atual (aberta)**. Com faturas anteriores não pagas, é fácil pagar a errada. O `HomeObligations` olha só o mês anterior (não vê duas faturas atrasadas).
- Cartão Nubank sem `payment_account_id`.

---

## 2. Decisões tomadas neste plano (registrar como ADRs)

- **ADR-020 Item de cartão é efetivado na data**: todo item de fatura (compra, parcela, assinatura) vira `settled` quando `date <= hoje`, por job diário e na subida. Atraso de cartão é **só** da fatura (`overdue`), nunca do item. Telas e consultas de "vencidos" ignoram `invoice_id is not null`.
- **ADR-021 Uma fonte para previsto**: Início e Planejamento usam o mesmo coletor de entradas (`collectProjectionEntries`) e o mesmo cálculo do core. Início = mês corrente do Planejamento.
- **ADR-022 Parcelamento ancorado na fatura**: plano em andamento no cartão é cadastrado/corrigido por "parcela N está na fatura de MÊS", não por data de compra estimada.
- **ADR-023 Caixinhas são contas-filhas**: `accounts.parent_account_id`; guardar/resgatar é transferência comum. Metas podem usar o saldo de uma caixinha como "guardado" (modo novo, ao lado do cofrinho no papel da ADR-017).
- **ADR-024 Inteligência em camadas**: (1) regras determinísticas explicáveis, (2) histórico do próprio usuário (descrição parecida já categorizada, `pg_trgm`), (3) IA **local** opcional (Ollama) só para o que sobrar. Nada é gravado pela IA sem a pessoa ver. Provedor online só se o dono do servidor configurar, com aviso na política de privacidade.

---

## Fase 11: Confiabilidade dos números (P0, fazer primeiro)

### 11.1 Efetivar itens de cartão na data
- **Onde**: novo `apps/api/src/jobs/card-items.ts` com `settleDueCardItems(db, today)`: todos os `transactions` com `invoice_id is not null`, `status = 'planned'`, `date <= today`, `deleted_at is null` → `settled`, `settled_at = now()`. Se tiver `debt_installment_id`, chamar `recordInstallmentPayment` (absorver o `settleDueCardInstallments` atual, mantendo o comportamento). Agendar no job das 02:00 e na subida (`server.ts`, `jobs/index.ts`).
- Consultas de vencidos: `dashboard` (`pastRows`, `upcomingRows`), `alerts` e filtro "previstos" de Lançamentos passam a excluir `invoice_id is not null`.
- **Aceite**: plano de 4x criado em 28/09 (fecha 21, vence 28); com hoje = 07/11, depois do job a parcela 2 está `settled`, `overdueCount = 0`, e o relatório por categoria de **novembro** (competência da fatura) inclui a parcela.
- **Testes**: integração em `installments.test.ts`/novo `card-items.test.ts`; recorrência no cartão idem; dívida no cartão continua marcando a parcela como paga.
- **Docs**: RN 4 (item de cartão efetivado na data), RN 9, ADR-020, remover a dúvida em aberto correspondente.

### 11.2 Previsto e "a pagar no mês" iguais no Início e no Planejamento
- **Onde**: extrair de `projection/routes.ts` um `collectProjectionEntries(db, spaceId, today, until)` (em `modules/projection/service.ts`). `buildDashboard` usa o mesmo coletor e `projectCashFlow(... months: 1)` para o mês corrente: `forecastBalance = months[0].closingBalance`, `toPay = fixas + dívidas + outras + faturas do mês` (novo campo `toPay` no schema `Dashboard`, a tela para de calcular).
- Próximos vencimentos: tirar itens de cartão e incluir **faturas a vencer** (linha virtual "Fatura Nubank, vence 28/01, R$ X", link para a fatura).
- **Aceite**: teste que cria conta, fixa, carnê e compra no cartão e compara `dashboard.forecastBalance === projection.months[0].closingBalance`.
- **Docs**: RN 1 (saldo previsto inclui faturas), RN 7, ADR-021.

### 11.3 Vencidos explícitos na projeção
- **Core**: `ProjectionMonth` ganha `overdue: Cents` (só no 1º mês: despesas previstas e faturas com vencimento antes de hoje). `closingBalance` continua descontando (conservador), mas a tela mostra separado: "Inclui R$ X vencidos e não confirmados → Resolver" (link para 12.6 ou para Lançamentos filtrado por atrasados).
- **Aceite/testes**: teste do core com entrada vencida; tela mostra o aviso.

### 11.4 Transferências com contas fora dos totais
- Transferência prevista entre conta incluída e não incluída entra na projeção como saída/entrada (`other_expense`/`income`); entre duas incluídas ou duas fora, ignorada. Idem para o saldo previsto do Início (via 11.2).
- **Testes** no core (classificação) e na API.
- **Docs**: RN 7.

### 11.5 Extrato de conta: pagamento de fatura nunca vira despesa comum (mínimo P0)
- `import/routes.ts`: aplicar `isInvoicePaymentLine` também em conta; o item vem marcado "Pagamento de fatura" com categoria técnica `invoice_payment` (fora dos relatórios). A ligação com a fatura vem em 12.3.
- Revisar padrões de `isInvoicePaymentLine` com exemplos reais (Nubank: "Pagamento de fatura"; MP: "Pagamento de fatura do cartão"; Inter: "PAGAMENTO FATURA"; Caixa: "PAG FAT CARTAO").
- **Testes**: core `import.test.ts` com essas linhas.

### 11.6 Fatura que importa (core) e tela de Cartões
- **Core** (`cards`): `invoiceToPay(rows, today)` → a fatura fechada/vencida/parcial **mais antiga** com restante > 0; senão a aberta. `unpaidInvoices(rows)` para a lista.
- **API**: `Card` ganha `invoiceToPay` e `unpaidCount` (já tem `cardLedger`).
- **Web** `CardsPage.tsx`: abre no `invoiceToPay`; linha do tempo de chips por mês (vencida em vermelho, fechada, paga, aberta); faixa "Você tem 2 faturas sem pagamento registrado"; no "Pagar fatura", se existir outra mais antiga em aberto, aviso com botão "Pagar a de novembro primeiro"; botão **"Já paguei pelo app do banco"** (conta + data + valor, padrão o restante). `HomeObligations` usa `invoiceToPay` (deixa de olhar só o mês anterior).
- **Aceite**: com faturas 11 e 12 sem pagamento e 01 aberta, a tela abre na 11.

### 11.7 Conta de pagamento do cartão
- Cartão sem `payment_account_id`: aviso na tela do cartão e no "Colocar em dia". Pagamento sugerido usa essa conta.

### 11.8 Navegação inteligente
- **Web**: `lib/links.ts` com `transactionHref(t)`: `debtInstallmentId` → `/dividas/:debtId`; `installmentPlanId` → `/parcelamentos/:id`; `invoicePaymentId` ou item de fatura → `/cartoes?cartao=&mes=`; `transferId` → edição da transferência; resto → `/lancamentos/:id`. A API inclui `debtId` em `Transaction` (join com `debt_installments`) e `invoiceMonth` quando houver fatura.
- Usar em Início, Lançamentos, fatura, busca. Na edição de item de cartão/parcela/dívida, faixa no topo: "Este lançamento faz parte de X → abrir".
- Relatórios: tocar numa categoria → `/lancamentos?categoria=&mes=` (ou intervalo). Planejamento: detalhe do mês lista os itens (API `GET /projection/month/:ym` com as entradas e links).
- **Aceite**: teste de unidade de `transactionHref`; E2E manual nas 4 telas.

### 11.9 Editar parcelamento e cadastro ancorado na fatura
- **Core** (`installments`): `replanCardInstallments(plan, anchor: { number, invoiceMonth })` → para cada parcela k, `invoiceMonth = anchor.invoiceMonth + (k − anchor.number)` e `date` coerente; testes com fechamento no dia do cadastro.
- **API**: `PATCH /installment-plans/:id` com `description`, `categoryId` (propaga a todas as parcelas não excluídas), `futureAmount` (parcelas em faturas abertas/futuras), `anchor` (mover parcelas entre faturas). Resposta de prévia (`?preview=1`) com o total de cada fatura antes/depois e aviso se uma fatura **já paga** muda de total. `POST /installment-plans` aceita `anchorInvoiceMonth` (alternativa a `firstDate` para plano em andamento).
- **Web**: "Editar" na tela do plano; em "+ › Parcelar › Já estou pagando" (cartão), trocar "parcela que vem na fatura aberta" por: "Qual parcela vem em qual fatura?" com seletor de fatura mostrando **mês e vencimento** e o estado (fechada/aberta). Em Parcelamentos, esconder cancelados por padrão.
- **Aceite**: reproduzir o caso Mercado Pago (cadastro em 05/10, fecha 5): escolher "parcela 2 na fatura de outubro" coloca a 3 em novembro. Corrigir um plano existente move as parcelas e recalcula status das faturas.
- **Docs**: RN 5.3 reescrita, ADR-022.

### 11.10 Higiene geral (rápido)
- `isPastDue` também no item da fatura? Não: com 11.1 o item não fica vencido. Conferir que nenhuma tela mostra "Venceu" para `invoice_id`.
- Teste de regressão "números batem": um cenário de integração único (`apps/api/src/test/consistency.test.ts`) com conta, cartão, parcelado, fixa, dívida e transferência que confere Início x Planejamento x Relatórios x Orçamentos no mesmo mês. Rodar sempre no CI.

---

## Fase 12: Importação inteligente e "Colocar em dia"

### 12.1 Classificador de linhas do extrato (core, sem IA)
- **Core** `packages/core/src/import/classify.ts`: `classifyStatementLine(line, ctx)` → `{ kind, confidence, reason, hints }`, `kind` ∈ `regular | own_transfer | invoice_payment | reserve_move (caixinha/aplicação/resgate) | card_installment | refund | fee | debt_payment`.
  - `own_transfer`: nome do usuário e variações, fragmento do CPF ("•••.287.176-••"), código de banco + conta de uma conta cadastrada ("NU PAGAMENTOS - IP (0260) ... Conta: 94458206-1").
  - `card_installment`: "Parcela 5/6", "PARC 05/06", "5/6" no fim.
  - `reserve_move`: "Aplicação RDB", "Resgate RDB", "Dinheiro guardado", "Dinheiro resgatado", "Cofrinho", "Caixinha", "Aplicação CDB".
  - `fee`: IOF, juros, multa, tarifa, anuidade. `refund`: estorno, reembolso, devolução.
  - `reason` em português, mostrado na tela ("Reconhecido como transferência para você: o nome SAMUEL FREITAS ABREU é o seu").
- **Dados**: migração com `accounts.bank_code` (texto, ex.: `0260`), `accounts.account_hint` (últimos dígitos/agência), `user_settings.self_identifiers` (jsonb: nomes, trecho do CPF). Tela de conta ganha os campos (com lista de bancos comuns); Configurações ganha "Como você aparece nos extratos".
- **Testes**: com as linhas reais do diagnóstico (anonimizar o CPF nos testes).

### 12.2 Transferências entre minhas contas
- Na prévia, `own_transfer` sugere "Transferência para **Caixa**" (conta escolhida pelo código do banco; editável). No commit cria o par `transfer_out`/`transfer_in` efetivado; a linha guarda `import_key`.
- `reconcileStatement` passa a aceitar candidatos `transfer_in`/`transfer_out`: quando o extrato da outra conta for importado, a linha casa com a perna que já existe (sem duplicar).
- Conta de destino não cadastrada → oferecer "Cadastrar conta" ou "Tratar como despesa".
- **Ação de correção** na edição do lançamento: "Converter em transferência" (receita/despesa → par de transferência, mantendo `import_key`). Serve para limpar importações antigas (ex.: o Pix de R$ 100 do PagBank).
- **Testes**: importar Nubank (saída para Caixa) e depois Caixa (entrada) → 1 transferência, 0 receitas/despesas.

### 12.3 Pagamento de fatura ligado à fatura certa
- Extrair de `cards/routes.ts` um serviço `payInvoice(tx, { invoiceId, accountId, amount, date, transactionId? })`.
- Na prévia, linha `invoice_payment` mostra a fatura candidata: cartões cujo nome/banco bate e faturas com restante > 0 que vencem até ~10 dias depois da data; prefere valor exato, depois a mais antiga. Commit chama `payInvoice` com o lançamento importado (parcial se menor). Se já existe pagamento manual igual, só liga.
- Ação "Converter em pagamento de fatura" na edição do lançamento.
- **Aceite**: extrato do MP com "Pagamento de fatura" R$ 43,46 em 10/12 → fatura MP 2026-12 fica `paid`, nada nos relatórios.

### 12.4 Parcelamentos na importação da fatura
- Linha `card_installment` k/N na fatura M:
  1. casa com parcela de plano existente nessa fatura → liga (`import_key` na parcela);
  2. existe plano com descrição/valor parecidos mas a parcela k está em **outra** fatura → sugestão "Corrigir posição do parcelamento X: parcela k na fatura M" (usa 11.9);
  3. nada → sugestão marcada "Criar parcelamento: k de N nesta fatura, R$ Y cada" (cria as parcelas k..N ancoradas em M; as anteriores não são criadas).
- Descrição limpa ("Pg *Newyorkperfum Byne") e categoria por regra/histórico.
- **Testes**: CSV Nubank com "Parcela 5/6" cria plano com a 6/6 na fatura seguinte; reimportar não duplica.

### 12.5 Saldo do banco x saldo do app
- **Core**: `parseOFX` lê `LEDGERBAL/BALAMT` e `DTASOF`. `explainBalanceGap(gap, candidates)`: procura 1 a 3 lançamentos cuja soma é exatamente a diferença (previstos não confirmados no período, efetivados sem par no extrato, prováveis repetidos, itens antes do início) e devolve as explicações ordenadas.
- **API/Web**: na prévia e depois do commit, "Saldo no banco em DD/MM: R$ X · no app: R$ Y · diferença R$ Z". Em CSV sem saldo, campo opcional "Quanto o app do banco mostra hoje?". Lista de explicações com ação (confirmar, excluir, marcar como repetido) e por último "Ajustar saldo" (fluxo existente, com "é rendimento").
- Grava `accounts.last_reconciled_at` e `last_reconciled_balance` quando bate.
- **Testes**: core com diferença exata de um previsto; API com OFX real de exemplo.

### 12.6 Assistente "Colocar em dia" (`/em-dia`)
- **Core**: `catchUpStatus(input)` → dias sem atualização por conta (última importação ou conferência), faturas fechadas sem pagamento, previstos vencidos por mês, receitas variáveis sem valor real, contas sem conta de pagamento.
- **API**: `GET /catch-up`. **Início**: cartão "Seu app está há 52 dias sem atualização. Colocar em dia (≈10 min)" quando houver pendência (some quando zerar).
- **Passos** (cada um pode ser pulado e retomado; progresso guardado em `user_settings.onboarding` ou tabela própria):
  1. **Ordem sugerida**: faturas dos cartões → contas de passagem (MP, Caixa, PagBank) → conta principal (Nubank). Explica por quê (o pagamento e a transferência casam com o que já foi importado).
  2. **Cartões**: por cartão, faturas sem pagamento: "Paguei tudo em [data] pela [conta]" / "Paguei parte" / "Não paguei" / "Importar a fatura".
  3. **Contas**: por conta, "Importar extrato desde DD/MM" (já abre a importação filtrada) ou "Só informar o saldo de hoje".
  4. **Previstos vencidos** agrupados por mês: Confirmar (com data/valor), "Não aconteceu" (exclui), "Mudar data"; em lote "Confirmar todas as fixas de novembro".
  5. **Valores variáveis**: salário e contas estimadas → valor real.
  6. **Conferência final**: saldo app x banco de cada conta (12.5). Tudo verde = "Em dia".
- **Aceite**: com o banco de produção copiado (restore de teste), o assistente lista as 21 pendências reais e zera tudo sem SQL manual.

### 12.7 Categorização por histórico (sem IA)
- Extensão `pg_trgm` (vem no Postgres, grátis; migração `create extension if not exists pg_trgm`). Item sem regra → busca o lançamento já categorizado mais parecido (similaridade ≥ 0,5, mesmo tipo) e sugere a categoria com o motivo "Parecido com 'Dl*Uberrides' (Transporte)". Ao aceitar 3 vezes o mesmo padrão, oferecer criar a regra.
- **Testes**: API com histórico.

### 12.8 Lembrete de importar
- Aviso push opcional `import_reminder` (padrão desligado): "Faz 15 dias que você não importa o extrato do Nubank". Configurável.

---

## Fase 13: Contas de passagem, caixinhas e transferências programadas

### 13.1 Caixinhas dentro das contas
- **Dados**: `accounts.parent_account_id` (um nível; check que a mãe não tem mãe; mesmo espaço). Filha herda `include_in_totals` da mãe.
- **API**: saldo da conta-mãe = próprio + filhas (`totalBalance`), e `available` (só o próprio). Guardar/Resgatar = `POST /transfers` comum.
- **Web**: em Contas, a mãe mostra "Disponível R$ X · Guardado R$ Y" e as caixinhas embaixo; botões "Guardar" e "Resgatar"; "Nova caixinha". Rendimento: "Ajustar saldo" com "é rendimento" (já existe).
- **Metas**: meta pode apontar para uma caixinha com "o guardado é o saldo da caixinha" (modo novo); o modo cofrinho no papel continua.
- **Importação**: `reserve_move` vira transferência entre a conta e a caixinha (na 1ª vez pergunta qual caixinha e cria regra).
- **Docs**: MD, RN 1 e 8, ADR-023.

### 13.2 Transferência recorrente
- `recurrences.type` aceita `transfer` com `to_account_id` (check: conta ≠ destino). Gera pares previstos; confirmar efetiva os dois.
- Caso de uso: "Todo dia 9: Nubank → Caixa, R$ 483,63 (juros de obra)" e "Nubank → Mercado Pago no vencimento da fatura".
- **Testes**: core `generateOccurrences` inalterado; API gera pares e respeita `recurrence_key`.

### 13.3 Cobertura de débitos (conta de passagem)
- **Core**: `coverageGaps(accounts, plannedByAccount, horizonDays = 10)` → para cada conta, o primeiro débito previsto que deixaria o saldo negativo, com o valor que falta.
- **Início** ("Precisa da sua atenção") e **aviso push** `coverage`: "Faltam R$ 483,63 na Caixa para o débito de 10/01 (Juros de obra). Transferir do Nubank?" → um toque cria a transferência (hoje, efetivada, ou prevista numa data).
- Marcar conta como "conta de passagem" (`accounts.pass_through`, opcional) só muda o texto/ordem; a regra vale para todas.
- **Docs**: RN 9 (tipo novo), RN 7.

---

## Fase 14: Organização e telas

### 14.1 Início revisado
Ordem: (1) saldo · previsto fim do mês (11.2) · a pagar no mês; (2) **Precisa da sua atenção**: faturas sem pagamento, atrasados, cobertura (13.3), app desatualizado (12.6), orçamento estourado; (3) Próximos 7 dias (com faturas e links 11.8); (4) Cartões e dívidas; (5) **Gastos do mês por categoria** (top 5 + "ver relatório", mesma fonte dos Relatórios: competência); (6) **Menor saldo previsto nos próximos 60 dias** (do Planejamento). Entradas/Saídas do mês passam a usar a mesma regra dos Relatórios (competência, sem técnicas) para não divergir.

### 14.2 Tela "Compromissos" e Parcelamentos com filtros
- `/compromissos` (no "Mais" › Dia a dia, e atalho no Início): tudo o que tenho a pagar, **agrupado por mês**: faturas (com as parcelas dentro), carnês, parcelas de dívida, fixas. Filtros em chips: mês, tipo, conta/cartão, situação (atrasado / a vencer / pago). Totais por mês. Seção "Atrasados" no topo.
- Parcelamentos: filtros por cartão/conta, situação (ativos, terminando em até 2 meses, quitados, cancelados), ordenar por "termina primeiro" e "maior parcela"; resumo "Em janeiro você paga R$ X de parcelas".
- **API**: `GET /commitments?from=&to=` (agrega o que já existe; sem tabela nova).

### 14.3 Planejamento mais honesto
- Detalhe do mês lista os itens (11.8).
- Opção "Incluir gasto médio do cartão" (média das compras **à vista** dos últimos 3 meses por cartão, como `estimated`), ligada por padrão nos meses sem fatura fechada, com explicação.
- "Como calculamos" (texto curto recolhido).
- Pior caso do imóvel (prazo do contrato), que estava em Dúvidas em aberto.

### 14.4 Lançamentos
- Filtro "Atrasados" e seleção múltipla (confirmar, excluir, trocar categoria).
- Relatórios com toque na categoria (11.8).

---

## Fase 15: IA local (opcional, depois das Fases 11–13)

**Por que depois:** as Fases 12.1, 12.7 e as regras resolvem a maior parte sem IA, de forma explicável e instantânea. A IA entra para o que sobrar.

**Capacidade do servidor (medido em 28/12/2026):** 12 núcleos, 15 GB de RAM (~9 GB livres), **sem GPU**, dividido com Jellyfin, Hytale e outros apps. Conclusão: modelo pequeno quantizado (≈3B parâmetros, ~2,5 GB de RAM) via Ollama, rodando em segundo plano, com limite de CPU. Modelo de 7B (~5 GB) é arriscado com os outros serviços.

### 15.1 Infra
- Serviço `ollama` no `infra/docker-compose.yml` em `profiles: [ai]`, rede interna só com a API, `cpus: 4`, `mem_limit: 5g`, volume para os modelos. Modelo inicial `qwen2.5:3b-instruct` (bom em português e em JSON). Variáveis `AI_PROVIDER=none|ollama` (padrão `none`), `AI_URL`, `AI_MODEL`.
- **Tarefa de medição** antes de seguir: tempo por lote de 30 linhas; meta < 60 s em segundo plano. Se não atingir, testar `qwen2.5:1.5b` ou `llama3.2:3b`.
- **ADR-024** e atualização da política de privacidade (dados não saem do servidor com Ollama).

### 15.2 Categorização assistida na importação
- `apps/api/src/ai/provider.ts` (interface `suggestCategories(items, categories, examples)`; implementações `none` e `ollama`, com timeout e JSON validado por Zod).
- Só itens sem regra e sem sugestão do histórico. Job pg-boss por lote; a prévia não espera: as sugestões chegam por `GET /import/suggestions/:batchId` (polling a cada 3 s) e aparecem com o selo "Sugestão automática". Nunca grava sem a pessoa ver; aceitar sugere criar regra.
- Prompt com: categorias do espaço, 30 exemplos recentes já categorizados (descrição → categoria), linhas só com descrição normalizada, valor e sinal (sem nomes completos de pessoas: mascarar CPF/nome próprio quando `own_transfer`).

### 15.3 Lançamento por texto
- Primeiro sem IA (core `parseQuickEntry`): "mercado 52,90 nubank ontem" → valor, conta/cartão pelo nome, data (hoje/ontem/dd/mm), categoria por regra/histórico, "3x" vira parcelado. Campo no topo do "+".
- IA só como reserva para frases que o parser não entende (se `AI_PROVIDER` ligado).

### 15.4 Se fizer falta
- Extrato em PDF (Mercado Pago, Caixa): extrair texto com `pdfjs-dist` (grátis) + leitor por banco; IA local como reserva para layout desconhecido.
- Resumo mensal em linguagem natural no push (opcional).

---

## Fase 16: Limpeza dos dados reais do Samuel (depois do deploy das Fases 11–13)

Fazer **pelo app** (de preferência pelo "Colocar em dia"), não por SQL. Backup antes (`docker exec finapp-backup sh -c '. /etc/backup.env && backup.sh'`).

- [ ] Conferir que o job de 11.1 efetivou as parcelas de cartão (Início sem "vencidos" de cartão).
- [ ] Nubank: definir a conta de pagamento do cartão (Nubank).
- [ ] Nubank, fatura de junho/2026: excluir "Dsscomercial - Parcela 6/12" (R$ 240, duplicata da parcela do iPhone) e conferir que a fatura some de Cartões.
- [ ] Nubank, "Pg *Newyorkperfum Byne - Parcela 5/6": converter em parcelamento (criar a 6/6 na fatura 2026-11) ou reimportar a fatura com 12.4.
- [ ] Mercado Pago, "Parafusadeira" e "Compras": conferir no app do banco em que fatura caiu cada parcela e usar "Corrigir posição" (provavelmente parcela 2 em outubro/2026).
- [ ] Registrar os pagamentos das faturas: Nubank 2026-11 e 2026-12, Mercado Pago 2026-12 (ou importar os extratos de conta de novembro e dezembro para casar sozinho, 12.3).
- [ ] Cadastrar `bank_code` das contas (Nubank 0260, Mercado Pago 0323, PagBank 0290, Inter 0077, Caixa 0104) e "Como você aparece nos extratos" (nome + trecho do CPF).
- [ ] Converter em transferência o Pix "SAMUEL FREITAS ABREU - PAGSEGURO" de 03/10 (R$ 100, hoje receita).
- [ ] Apartamento Miami: conta de pagamento → **Caixa**; Caixa passa a somar nos totais; transferência recorrente Nubank → Caixa no dia 9 (13.2) ou usar o aviso de cobertura (13.3).
- [ ] Conferir se "Entrada Apartamento" (cartão de terceiro, R$ 437, 13/21 pagas) e "Apartamento Miami: Entrada" (R$ 288,33, 13/24) são compromissos diferentes (parecem ser, mas confirmar para não pagar em dobro na projeção).
- [ ] Importar os extratos de 07/11 até hoje de todas as contas e as faturas de novembro, dezembro e janeiro; resolver os previstos vencidos restantes (Manutenção Aparelho, Seguro Moto, salários de nov/dez, receita "Sharliene Parcela Iphone").
- [ ] Conferência final de saldo de cada conta (12.5).

---

## Ordem de execução e tamanho estimado

| Ordem | Tarefas | Tamanho | Por quê |
|---|---|---|---|
| 1 | 11.1, 11.10 (teste de consistência) | P | Para de mostrar atraso falso e de esconder gastos |
| 2 | 11.2, 11.3, 11.4 | M | Números iguais em todas as telas |
| 3 | 11.6, 11.7, 11.5 | M | Não pagar fatura errada, não contar em dobro |
| 4 | 11.9 | M | Corrige o problema do Mercado Pago |
| 5 | 11.8 | P | Navegação |
| 6 | 12.1, 12.2, 12.3 | G | Transferências e faturas reconhecidas no extrato |
| 7 | 12.4, 12.5, 12.7 | G | Parcelas na fatura, saldo conferido, categorias |
| 8 | 12.6 | G | "Colocar em dia" (usa tudo acima) |
| 9 | 13.1, 13.2, 13.3 | G | Caixinhas, contas de passagem |
| 10 | Fase 16 | — | Samuel, pelo app |
| 11 | 14.x | M cada | Telas |
| 12 | 15.x | G | IA local, opcional |

P = até meio dia de IA, M = 1 sessão, G = 2+ sessões. Deploy em lotes: depois da linha 4 (já resolve os erros que o Samuel viu) e depois da linha 8.

## Riscos e cuidados
- **11.1 muda dados em massa** (efetivação). É idempotente e reversível no sentido de negócio (o item continua na fatura), mas faça backup antes do primeiro deploy.
- **11.9 mexe em faturas já pagas**: a prévia precisa mostrar a mudança de total e pedir confirmação; nunca mover pagamentos, só itens.
- **12.2 transferências**: o casamento da 2ª perna depende da tolerância de data (até 2 dias úteis; Pix é na hora, TED pode levar 1 dia útil). Na dúvida, "parece a mesma transferência" desmarcado, como já é feito com repetidos.
- **Privacidade**: o classificador usa nome/CPF parcial do próprio usuário; guardar em `user_settings` e não registrar no audit log.
- **Fase 15**: limitar CPU para não derrubar os outros serviços do servidor; padrão desligado.
