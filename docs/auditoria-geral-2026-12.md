# Auditoria Geral do FinApp — Dezembro/2026

Documento consolidado da auditoria técnica e de UX realizada em **29/12/2026** (commit base `51f7055`), cobrindo:

- Motor financeiro, regras de cálculo e API (`packages/core`, `packages/shared`, `apps/api/src`)
- Subsistema de IA local, memória individual e assistente (`apps/api/src/ai`, `modules/assistant`, `modules/ai-memory`, `modules/quick-entry`, `jobs/ai-import`, `jobs/summaries`)
- Front-end, UX/UI, responsividade mobile e cache reativo (`apps/web/src`)
- Integridade estrutural do banco de produção e infraestrutura/backups (somente métricas agregadas, sem dados pessoais)

> Nenhum dado pessoal (nomes, CPFs, números de conta ou descrições reais de transações) é registrado neste documento.

---

## 1. Resumo executivo

O FinApp está funcionalmente maduro, com excelente base de isolamento por espaço nas consultas principais, suíte de testes consistente, e zero divergências estruturais graves nos dados limpos de produção (`0` transações em categorias arquivadas, `0` faturas pendentes até `2026-12`, `0` transferências órfãs, `0` inconsistências em `installment_plans`).

Entretanto, a auditoria identificou **15 problemas críticos (P0)** — incluindo um **alerta operacional urgente no backup externo** — além de achados altos (P1), médios (P2) e baixos (P3) que explicam comportamentos estranhos relatados no uso diário (edição de transferências/terceiros travada, números divergentes entre Início/Compromissos/Resumos, respostas erradas em consultas de mês nomeado ou simulação no chat, lentidão/timeouts quando a IA importa extratos, e falhas de layout/sobreposição no celular).

O plano de correção está dividido em **4 fases executáveis (Fases 19 a 22)**, priorizando segurança, integridade financeira e confiabilidade antes de performance e novas ideias.

---

## 2. Diagnóstico real de produção e infraestrutura

### 2.1 ALERTA CRÍTICO — Backup externo interrompido por lock órfão no `restic`

- **Evidência:** o log de `finapp-backup` em `29/12/2026 03:00` concluiu o snapshot local `70e11d4e`, mas falhou em `restic forget --prune` com:
  `repository is already locked by PID 333 on finapp-backup by root (lock created at 2026-12-28 22:37:05)`.
- **Impacto:** como `infra/backup/backup.sh` usa `set -eu`, o erro aborta o script **antes** do `rclone sync` para `gdrive:finapp-backup`. A cópia externa no Google Drive não é atualizada desde antes do lock órfão.
- **Ação necessária:** confirmar remoção do lock órfão (`restic unlock`), executar `backup.sh` completo e adicionar rotina/aviso de saúde de backup (Tarefa `19.1`).

### 2.2 Saúde estrutural do banco de produção (contagens agregadas)

| Verificação | Resultado | Observação |
|---|---|---|
| Transações ativas em categorias arquivadas/excluídas | `0` | Limpo |
| Transferências ativas sem par (`transfer_id`) | `0` | Limpo |
| Faturas pagas sem pagamento registrado (com despesas > 0) | `0` | Limpo |
| Planos de parcelamento ativos com contagem divergente | `0` | Limpo |
| Orçamentos em categoria arquivada/excluída | `0` | Limpo |
| Regras (`category_rules`) apontando para categoria arquivada | **`2`** | Duas regras antigas de estorno/crédito apontam para categoria arquivada; migrar/limpar na Tarefa `19.1` |
| Lançamentos efetivados (`income`/`expense`) sem categoria | **`20`** | `6` despesas e `14` receitas — candidatos à assistente de faxina (Ideia 2) |
| Reembolsos sem vínculo (`reimburses_transaction_id IS NULL`) | **`14`** | Não abatem a despesa original automaticamente nos relatórios até serem vinculados |
| Linhas duplicadas potenciais (mesma conta/fatura, data, valor e descrição) | `4` conta / `5` cartão | Revisão opcional (podem ser compras idênticas legítimas) |
| Volume geral | `438` tx ativas (`104` excluídas), `4` conversas IA (`44` msgs), `20` memórias, `12` regras | Banco leve (`~51 MiB` RAM) |

### 2.3 API, observabilidade e segurança

- **`apps/api/src/app.ts`:** não aplica headers HTTP de segurança (`@fastify/helmet` / CSP), embora previsto em `docs/arquitetura.md`.
- **Ruído de logs:** `/api/health` registra requisição/resposta a cada 30 s (~2.880 pares/dia) sem `logLevel: 'silent'`.
- **Rate limit de IA:** não há limite de requisições nas rotas custosas (`/assistant/ask*`, `/quick-entry/parse-image`, `/import/preview` com visão/OCR).
- **Status interno exposto:** `GET /api/ai/status` (`apps/api/src/app.ts:123-131`) devolve `provider` e `model` ao cliente autenticado, contradizendo a regra de não expor nomes internos do modelo ao usuário final.
- **Containers e recursos:** `finapp-api` (`~85 MiB`), `finapp-db` (`~51 MiB`), `finapp-ollama` (`34 MiB` ocioso, limite `7 GiB`), `finapp-backup` (`~88 MiB`). Porta `11434` permanece fechada externamente.

---

## 3. Mapa consolidado de bugs e falhas por severidade

### 3.1 Críticos (P0)

| # | Área | Achado | Localização | Impacto |
|---|---|---|---|---|
| 1 | Infra | Lock órfão no `restic` trava `forget --prune` e aborta `rclone sync` | `infra/backup/backup.sh` | Cópia externa no Google Drive parada |
| 2 | Segurança | `throttle.waitSeconds` é checado **depois** de verificar a senha em `POST /api/me/delete` | `apps/api/src/modules/me/routes.ts:146-166` | Força bruta ilimitada de senha na exclusão de conta (erro 400 antes do bloqueio) |
| 3 | Segurança / Isolamento | `updateCardItem` espalha `fields` sem validar `reimbursesTransactionId`/`linkedTransactionId` no `spaceId` e ignora `specialKind`; `loanItems` em `import/commit` não chama `assertContact`; `POST /index-values` grava em tabela global `index_values` | `apps/api/src/modules/transactions/routes.ts:669-709`, `apps/api/src/modules/import/routes.ts:1711-1778`, `apps/api/src/modules/debts/property.ts:318-335` | IDOR entre espaços, `contactId` de outro espaço e sobrescrita global de índices (INCC/IPCA/IGP-M) bloqueando o job oficial |
| 4 | Dados / Importação | `POST /import/commit` não é atômico e `extendStart` soma itens já existentes (`importKey`) | `apps/api/src/modules/import/routes.ts:1245-1261, 1277-1850` | Reenvio pode deslocar `accounts.initialBalance` permanentemente; falha no meio grava dados parciais |
| 5 | Front-end | Edição de qualquer transferência inicializa `toAccountId: ''` com campo bloqueado (`transferAccountsLocked`) | `apps/web/src/pages/transactions/EntryPages.tsx:730-733`, `EntryForm.tsx:183-184, 562-571` | Botão "Salvar alterações" fica **sempre desabilitado** |
| 6 | Front-end / API | `EditEntryPage` não recebe `specialKind` da API; infere apenas por `reimbursesTransactionId` | `apps/web/src/pages/transactions/EntryPages.tsx:742-766`, `EntryForm.tsx:664-682`, `apps/api/src/modules/transactions/routes.ts:418-451` | Editar `third_party` ou reembolso sem vínculo falha ou converte o lançamento em despesa/receita comum |
| 7 | Motor / Relatórios | `GET /commitments` e `buildDashboard` (`expense.planned`/`income.planned`) excluem `categories.isSystem = true` sem exceção para `debtInstallmentId` | `apps/api/src/modules/commitments/routes.ts:50-65`, `apps/api/src/modules/dashboard/routes.ts:53-70` | **Todas** as parcelas de dívida (`systemKey = 'loan'`) somem de Compromissos e divergem de `toPay` no Início |
| 8 | Motor / Projeção | `propertyWorstCase=true` busca `debtInstallments.transactionId` (nulo em parcelas previstas) | `apps/api/src/modules/projection/service.ts:322-324`, `apps/api/src/modules/debts/service.ts:232-255` | Juros de obra extras são somados sem deslocar o financiamento (contagem dupla) |
| 9 | Motor / Cartões | Antecipação mantém parcelas como `status='planned'` com data futura, enquanto desconto entra `settled` hoje com `categoryId = null` (mesma falta de categoria no estorno de `cancel`) | `apps/api/src/modules/installments/routes.ts:346-421` | Parcelas antecipadas somem de Relatórios e Orçamentos da fatura aberta até chegar a data original |
| 10 | IA / Resumos | `summarizeInsights` recebe centavos brutos sem aviso no prompt (`jobs/summaries.ts` e `insights/routes.ts` misturam reais/centavos); além de chamar Ollama antes de checar `dedupeKey` | `apps/api/src/jobs/summaries.ts:208-261`, `apps/api/src/modules/insights/routes.ts:25-33`, `apps/api/src/ai/ollama.ts:661-681` | Valores inflados em **100×** nas narrativas e push; desperdício de CPU em reexecuções |
| 11 | IA / Chat | Prefetch de `/assistant/ask-stream` ignora mês nomeado, fixa `kind: 'expense'`, zera deltas de `simulate_scenario` e corta JSON em `3500` chars | `apps/api/src/modules/assistant/routes.ts:939-966` | Respostas erradas ou alucinadas para *"novembro"*, *"receitas"* e simulações *"E se…"* |
| 12 | IA / Concorrência | `OLLAMA_NUM_PARALLEL=1` sem fila de prioridade; `processAiImportBatch` roda até ~6 min sem pausa/abort; PDF escaneado de 3 páginas roda 3×60 s síncronos | `infra/docker-compose.yml:80`, `apps/api/src/ai/ollama.ts:75-122`, `apps/api/src/jobs/ai-import.ts:10-12`, `apps/api/src/modules/import/routes.ts:329-344` | Timeout de 60 s no chat durante importações e risco de Cloudflare `524` (100 s) |
| 13 | IA / Importação | `suggestImportLines` e `quick-entry` não validam `matchedCat.kind === line.type` | `apps/api/src/ai/ollama.ts:156-164, 272-279`, `apps/web/src/pages/import/ImportPage.tsx:480-481`, `apps/api/src/modules/quick-entry/routes.ts:127, 213` | `SelectMenu` fica visualmente em branco e `POST /import/commit` falha com `400 category_kind_mismatch` |
| 14 | IA / Memória | `ai-import.ts` concatena `userMemories` **depois** de até 30 transações e `ollama.ts` executa `examples.slice(0, 30)` | `apps/api/src/jobs/ai-import.ts:102-119`, `apps/api/src/ai/ollama.ts:213` | **100% das memórias individuais** são descartadas na importação em espaços com ≥ 30 lançamentos |
| 15 | PWA / Offline | `flushQueue()` não tem mutex/lock (montagem + evento `online` disparam em paralelo) e `auth/guards.tsx` bloqueia boot offline a frio | `apps/web/src/lib/offline-queue.ts:55-70`, `apps/web/src/components/OfflineBanner.tsx:18-37`, `apps/web/src/auth/guards.tsx:31` | Lançamentos offline podem ser enviados em duplicidade; app não abre `/lancar` sem rede a frio |

---

### 3.2 Altos (P1)

#### Motor financeiro e API
- **Corte em `-28` na projeção/simulação da IA:** `apps/api/src/modules/assistant/tools.ts:253` e `apps/api/src/modules/insights/service.ts:127` ignoram dias 29–31 do último mês (devem usar `endOfMonth`).
- **Exclusão de recorrência deixa mês atual órfão:** `DELETE /recurrences/:id` (`apps/api/src/modules/recurrences/routes.ts:497`) compara `recurrenceKey` (`'2026-04#0'`) com `'2026-04-15'` (`'#' < '-'` em ASCII) em `service.ts:213`.
- **Resumos push divergem de Relatórios/Início:** `apps/api/src/jobs/summaries.ts:31-73` não junta `invoices`, trata estornos de cartão como receita e não abate reembolsos.
- **`invoiceLedger` descarta crédito líquido negativo e ignora `isPastDue` no rollover parcial:** `packages/core/src/cards/index.ts:171-185, 236-267`.
- **Edge cases de reembolso e `by-category` vs `monthly`:** `totalsByMonth` (`apps/api/src/modules/budgets/service.ts:66-100`) não exige `orig.status = 'settled'`, não exclui `reimbursesTransactionId IS NOT NULL` em receitas e `PATCH`/`batch` não limpam `reimbursesTransactionId` ao trocar para categoria comum (`transactions/routes.ts:550-565`); categorias negativas somem de `by-category` (`reports/routes.ts:46 vs 82`).
- **Conciliação de fatura de cartão sem checar descrição:** `import/routes.ts:656` usa `{ plannedDays: Infinity, settledDays: Infinity }`, podendo engolir compras distintas de mesmo valor no mesmo ciclo.
- **Lotes e `PATCH` burlando travas de domínio:** `POST /transactions/batch` (`delete`) não bloqueia `installmentPlanId`/`debtInstallmentId`; `batch` (`settle`) e `catch-up/settle-batch` permitem `status='settled'` em data futura; `PATCH`/`DELETE /transactions/:id` não sincronizam nem revertem `debtInstallmentId` (`transactions/routes.ts:180-250, 535-585, 715-742`, `catchup/routes.ts:310-337`).
- **`generateAlerts` não usa `collectProjectionEntries`:** `apps/api/src/jobs/alerts.ts:85-133` diverge do Início/Planejamento (ADR-021).
- **Mudar `completionDate` do imóvel apaga correções/amortizações anteriores** (`apps/api/src/modules/debts/property.ts:31-68, 113-149`); fase variável aceita `amount < paidAmount` (`property.ts:196-215`).

#### Subsistema de IA
- **Janela `numCtx: 2048` trunca prompts no chat:** `apps/api/src/modules/assistant/routes.ts:723, 988` (system + contexto + memórias + histórico podem passar de 2.800–3.600 tokens).
- **Ações conversacionais multi-turno quebradas:** resposta de acompanhamento perde valor/data/conta anteriores; `LAST_ASKED_REMINDER_RE` não casa com a mensagem gerada; `ai_messages` não persiste `proposed_action` (`guardrails.ts:182-186, 234-249`, `assistant/routes.ts:105-179`, `db/schema/ai.ts:87-104`).
- **Argumentos inválidos em tool calling derrubam `POST /assistant/ask` com 400:** `executeAssistantTool` usa `.parse()` sem `try/catch` (`assistant/routes.ts:752-763`, `tools.ts:187, 213, 280, 362`).
- **`RUN_JOBS=false` gera polling infinito em `/importar`:** `server.ts:68-70` resolve silenciosamente sem enfileirar e `ImportPage.tsx:443-499` não tem limite de tentativas.
- **Parcelamentos no chat (`ActionConfirmCard`):** não exibe nem edita `installments` (envia `totalAmount` como valor de 1 parcela); `parseQuickEntry` não seleciona cartão quando `installments > 1`; teto diverge (`420` em `ai/schemas.ts:32` vs `48` em `packages/shared`).
- **Zod tudo-ou-nada em lotes de 10 linhas:** 1 campo longo acima de `.max(40)`/`.max(240)` descarta as 10 sugestões (`apps/api/src/ai/schemas.ts:5-16`).

#### Front-end e UX
- **Invalidação de cache incompleta em `apps/web/src/lib/queries.ts`:** `useInvalidateMoney()` deixa desatualizados `cards`, `budgets`, `reports`, `commitments`, `goals` (com saldo da caixinha), `debts`, `insights`, `couple` e `consolidated`; `balanceCheck` não invalida `transactions`.
- **17 ocorrências de `.form__actions` inexistente** (a classe definida é `.form-actions` em `app.css:1427`) em 8 páginas (`GoalsPage`, `BudgetsPage`, `CategoriesPage`, `SettingsPage`, `DeleteAccountCard`, `TwoFactorCard`, `GroupPage`, `InvitesPage`), além de `className="check"` indefinido em `CatchUpPage.tsx:220`.
- **Colisão de z-index e posicionamento mobile/tablet (`app.css:381, 461, 2089, 3586-3700`):** entre `640px` e `1023px`, `.assistant-fab` fica sobre a aba "Mais" da barra inferior; `.select-menu--open` (`z-index: 40`) aprisiona o bottom sheet sob o FAB e os Toasts; no mobile o FAB cruza com CTAs inferiores.
- **Query param quebrado em Fixas:** `RecurrencesPage.tsx:179-184` usa `?descricao=`, mas `RecurrenceFormPage.tsx:644` lê `desc`.
- **`PayForm` (`CardsPage.tsx:102-108, 175-225`):** não reseta `alreadyReflectedInBalance` quando a data volta para hoje (risco de marcar fatura como paga sem descontar da conta); corrida de inicialização de `accountId` também presente em `CatchUpPage.tsx:66`.
- **`CardTile` mostra mês de `dueDate` em vez de `referenceMonth`** (`CardsPage.tsx:55, 66`), gerando risco de confundir qual fatura pagar.
- **`ImportPage.tsx`:** mantém `SelectMenu` de categoria ativo quando `specialKind` está selecionado (descartado silenciosamente no commit, L656); clicar em "Nova caixinha"/"Cadastrar conta" navega para `/contas/nova` sem `?retorno=` e apaga toda a prévia.
- **`ActionConfirmCard.tsx`:** força `status: 'settled'` em datas futuras (L171) e falha em silêncio se transferência tiver origem = destino (L205).

---

### 3.3 Médios (P2) e Baixos (P3)

#### API e Core
- **`POST /import/commit` conflito `23505` em `matchId`** se linha excluída já possuir `(accountId, importKey)`; `importKeys` não desambigua `FITID` repetido no mesmo OFX (`import/routes.ts:1310-1350`, `packages/core/src/import/index.ts:267-276`).
- **Float math e direção ausente no parser PDF:** `packages/core/src/import/pdf.ts:31-47, 320-346` usa `Math.round(Math.abs(num) * 100)` e não chama `inferDirectionSign` em linhas sem sinal explícito.
- **Rollover de orçamento usando UTC e sobrescrita mensal:** `apps/api/src/modules/budgets/service.ts:147-158`.
- **Contas/cartões arquivados:** ainda recebem gerados em `materialize`/`syncPlannedEntries`; vazam em `catch-up` e `summary-ai`; faturas em aberto de cartões arquivados ficam fora de `net-worth` e `coverage`; `netThirdParty` omite `lte(date, t)`; `spotRows` de `averageSpotCardSpend` não exclui técnicas nem estornos (`recurrences/service.ts:111`, `debts/service.ts:182`, `catchup/routes.ts:109, 355`, `reports/routes.ts:124, 152`, `projection/service.ts:191, 239, 424`).
- **Categorias sistema/estornos vazando em IA/Insights:** `get_top_expenses` (`LIMIT` antes de filtrar `!isSystem` em JS), `insights/service.ts`, `recurrences/routes.ts:206`, `debts/routes.ts:211`.
- **Desconto parcial ignorado** em `syncPlannedEntries` e `debtSummary` (`debts/service.ts:213`, `packages/core/src/debts/index.ts:569`).
- **Categorias arquivadas vazando** em `quick-entry` (sombreando regra válida), `ai-import` (`exampleRows`) e `saveRule` (`onConflictDoNothing` impede atualizar regra antiga).
- **Oráculo de espaço em `POST /api/invites`** (checa `type` antes de `role` e omite `isNull(spaces.deletedAt)`) e validações ausentes em `racha/link.ts:106-128`.
- **`PATCH /cards/:id`:** usa `gte(closingDate, today())` em vez de `gt`, falta guarda `closingDate <= dueDate`, ignora `closingDayGoesToNext` (`cards/routes.ts:146-170`).
- **Paginação `overdue=true` em feriados:** pós-filtro em JS pode devolver `nextCursor: null` antes do fim (`transactions/routes.ts:131-145`).
- **Hotspots N+1 e índices faltantes:** `GET /installment-plans` chama `cardLedger` por plano; `cardLedger` faz `UPDATE` em rotas de leitura; `debts`, `reports` e `assistant/tools` chamam `installmentsOf` em loop; faltam índice parcial `(space_id, date) WHERE deleted_at IS NULL AND status = 'planned'` e índice em `transactions.invoice_payment_id`.

#### IA
- **Guardrails:** bloqueio de segurança barra perguntas legítimas (*"Como excluo uma despesa?"*, `guardrails.ts:53`); perguntas sem palavra inicial fixa viram `create_entry` (`guardrails.ts:216-231`); streaming envia deltas antes de `sanitizeAssistantReply` (`INTERNAL_LEAK_PATTERNS` não cobre `llama`/`gemma`/`deepseek`/`mistral`).
- **Memória individual (`ai_memories`):** corrida TOCTOU em `import/commit` sem `await`; `POST /ai/memories` não impõe teto de 50 enquanto `GET` limita a 50; notas de regra (`rule_note`) duplicam `categoryRules` e ficam obsoletas; mascaramento PII incompleto em `recordLearnedMemory`; UI sem editar ou pausar/ativar memória.
- **`GET /catch-up/summary-ai`:** consulta `variable` diferente de `GET /catch-up`, sem cache e sem `sanitizeAssistantReply` (`catchup/routes.ts:354-420`).
- **Português informal:** `parseAmountCents` pega o primeiro número (*"3 camisetas por 120 reais"* → `R$ 3,00`); *"mandei 50 para João"* vira transferência própria; `cleanDesc` remove preposições no meio (*"Pão de Açúcar"*); IA sobrescreve data determinística; `parseReminderFromText` agenda `"05/01"` no passado em dezembro (`packages/core/src/quick-entry/index.ts`, `quick-entry/routes.ts:140`, `assistant/routes.ts:66`).
- **Streaming:** abort no meio concatena fallback sobre texto parcial; `catch` sem `try/catch` interno; stream vazio sem `done` não mostra erro; troca de espaço `A → B → A` pode injetar chunks antigos (`ollama.ts:535`, `assistant/routes.ts:998-1015`, `assistant-context.tsx:128, 364`).
- **Higiene / Operação:** `GET /api/ai/status` sem `staleTime` consulta `/api/tags` a cada foco de aba; `pdftoppm` sem `{ timeout }` (`pdf-extract.ts:113`); `BALANCE_DESC_RE` sem acento (`ai/schemas.ts:56`); falta retenção em `ai_import_batches` e paginação de conversas; atalhos determinísticos (`fast_tool`/`propose_action`) bloqueados quando `AI_PROVIDER=none`.
- **UI de IA:** `"Gerar explicação com IA"` em `InsightsPage` aparece mesmo com IA desligada e falha em silêncio; `ChatPanel` usa `idx` como React `key`; textos em `ImportPage`, `CatchUpPage`, `InsightsPage` e `AssistantPage` ainda usam termos como *"IA"* ou *"servidor"*. *(Nenhum nome de modelo/Ollama aparece no texto da UI.)*

#### Front-end e UX
- **`TransactionsPage.tsx`:** não sincroniza filtros com URL; faltam filtros **Sem categoria**, **Terceiros** e **Reembolsos**; filtro `transfer` roda no cliente (só primeiros 100 itens); totais do topo misturam técnicas/pagamento de fatura/previstos; `categoryReportHref` perde filtro para `'none'` e `'Outras'` (`lib/links.ts:60-71`).
- **`PlanningPage.tsx:183`:** faixa de atrasados vai para `/lancamentos` sem `?atrasados=1`.
- **`ReportsPage.tsx` / `BarChart.tsx`:** eixo Y vaza valores com "Ocultar valores" ativo (`compactBRL`); `BarChart` sem suporte a toque no celular; dívidas não clicáveis; barras de categoria monocromáticas.
- **`CatchUpPage.tsx`:** não exibe erros de mutação em `PlannedCatchUpRow`/`AccountBalanceRow`; divergência entre `daysStale > 0` (card) e `stale >= 15d` (banner); `variableEntries` ausente na lista de motivos.
- **Erros, confirmações e travas de envio duplo:** faltam em `GoalsPage`, `BudgetsPage`, `InsightsPage` (meses em ISO bruto, itens não clicáveis, `<input type="number">`) e `RemindersPage`.
- **`AssistantContext`:** falta `AbortController` na troca de espaço e controle de sequência em `loadConversation`.
- **`EditEntryPage`:** não espera `cards.isPending` e sempre volta para `/lancamentos`.
- **`PlanPage.tsx`:** linhas estilizadas como link não são clicáveis nem mostram status; `back` ignora origem `/parcelamentos`; `count` de antecipação não é limitado ao `remainingCount`.
- **CSS / Diversos:** `--danger` indefinido em `.chat-clear-btn:hover` (`app.css:3093`, usar `--expense`); `.swatches`/`.swatch` duplicados; `aria-pressed` sem `aria-selected` em abas; caixinhas apertadas em `360px` (`AccountsPage.tsx:212-265`); dica desatualizada de importação em `More.tsx:167`; 3–4 atalhos simultâneos do assistente na Home; fetch desnecessário de 100 despesas em `/lancar`; `LockGate`/`NotificationsPage` sem `disabled` no envio; `PlansPage.tsx` somando atrasadas no mês atual.

### 3.4 Inventário de `<select>` nativos restantes (63 em 24 arquivos)

Apenas 4 arquivos já usam `SelectMenu` (`AccountFormPage`, `CatchUpPage`, `ImportPage` e barra em lote de `TransactionsPage`). Prioridade de migração:

1. **Alto impacto:** `TransactionsPage.tsx` (2), `EntryForm.tsx` (8), `EntryPages.tsx` (2), `CardsPage.tsx` (1), `CommitmentsPage.tsx` (2), `PlansPage.tsx` (2), `ActionConfirmCard.tsx` (3), `AppLayout.tsx` (1).
2. **Médio impacto:** `RecurrenceFormPage.tsx` (10), `NewDebtPage.tsx` (5), `DebtActions.tsx` (4), `CardFormPage.tsx` (4), `PlanPage.tsx` (4), `CoverageGapsCard.tsx` (2), `BudgetsPage.tsx` (1), `GoalsPage.tsx` (1), `CategoriesPage.tsx` (1).
3. **Demais:** `GroupPage.tsx` (4), `RachaPage.tsx` (1), `SimulatorsPage.tsx` (2), `AssistantPage.tsx` (1), `RemindersPage.tsx` (1), `SettingsPage.tsx` (1), `InvitesPage.tsx` (1).

---

## 4. Plano de execução — Fases 19 a 22

Cada tarefa segue o padrão do `AGENTS.md`: branch própria (`fix/...` ou `feat/...`), testes cobrindo o bug corrigido, `pnpm lint && pnpm typecheck && pnpm test`, atualização de `docs/roadmap.md`, e publicação segura com backup.

### Fase 19 — Integridade, segurança, backups e motor financeiro (P0)

- [x] **19.1 Saúde do backup, headers HTTP, logs e regras órfãs**
  - Desbloquear `restic` (`restic unlock`), rodar `backup.sh` completo e validar cópia no Google Drive.
  - Adicionar verificação automática de idade do último snapshot/sync externo (log + alerta).
  - Aplicar headers de segurança HTTP (`@fastify/helmet` ou hook equivalente com CSP compatível com PWA), silenciar logs de `/api/health` e adicionar rate limit nas rotas custosas de IA.
  - Migrar/remover as `2` `category_rules` antigas apontando para categoria arquivada.
- [x] **19.2 Isolamento entre espaços e proteção contra força bruta**
  - `POST /api/me/delete`: checar `throttle.waitSeconds` **antes** da senha e chamar `throttle.success` ao acertar.
  - `updateCardItem`: validar `reimbursesTransactionId`/`linkedTransactionId` via `findTransaction` e aplicar `specialKind`.
  - `POST /import/commit` (`loanItems`): validar `contactId` com `assertContact`.
  - `POST /api/invites`: retornar `404` se `!role` antes de inspecionar `spaces` (`deletedAt IS NULL`).
  - `POST /index-values`: restringir escrita global ou escopar override manual por `space_id`.
- [x] **19.3 Importação atômica/idempotente, edição e fila offline**
  - Envolver `POST /import/commit` em transação única; excluir `importKey`s já existentes no cálculo de `extendStart`; desambiguar `FITID` duplicado no mesmo arquivo; tratar conflito `23505` em `matchId`; trocar `onConflictDoNothing` por `onConflictDoUpdate` em `saveRule`.
  - Retornar `specialKind` no DTO `Transaction` e corrigir edição de transferências (`toAccountId` bloqueado) e de `third_party`/`reimbursement` em `EntryPages.tsx` + `EntryForm.tsx`.
  - Adicionar mutex em `flushQueue()` (`offline-queue.ts`) e permitir acesso offline a `/lancar` quando houver sessão prévia em cache (`auth/guards.tsx`).
  - Corrigir `parseBrlCents` (inteiros, sem float) e aplicar `inferDirectionSign` em linhas PDF sem sinal explícito.
- [x] **19.4 Confiabilidade dos cálculos e regras de domínio**
  - Liberar `debtInstallmentId` em `GET /commitments` e `buildDashboard` (`expense.planned`/`income.planned`).
  - Corrigir `postTxIds` em `propertyWorstCase=true` (`projection/service.ts`).
  - Antecipação de cartão: marcar parcelas movidas como `settled` na data `today()` e preencher `categoryId` em desconto/estorno.
  - `DELETE /recurrences/:id`: filtrar por `date >= today()` em vez de `recurrenceKey`.
  - `invoiceLedger`: usar `isPastDue` no rollover parcial e carregar crédito líquido negativo.
  - Reembolsos/Orçamentos: exigir `orig.status = 'settled'`, excluir `reimbursesTransactionId` de receitas, limpar vínculo ao recategorizar para comum, incluir categorias negativas no total de `by-category`, e corrigir rollover (`America/Sao_Paulo` + `createdAt` mais antigo).
  - Conciliação de cartão: limitar janela ou exigir similaridade de descrição em `settled`.
  - `batch` e `PATCH`/`DELETE`: proteger `installmentPlanId`/`debtInstallmentId`, bloquear `settled` futuro e sincronizar `debtInstallmentId`.
  - `generateAlerts` reutilizar `collectProjectionEntries` + `projectCashFlow`; `summaries.ts` reutilizar `totalsByMonth` e abater estornos/reembolsos.
  - Dívidas/Imóvel: preservar correções/amortizações ao mudar `completionDate`, validar `amount >= paidAmount`, subtrair `discount` em `syncPlannedEntries`/`debtSummary`.
  - Contas/cartões arquivados e `racha/link.ts`: filtrar arquivados em `materialize`/`catch-up`, manter faturas em aberto de cartões arquivados em `net-worth`/`coverage`, filtrar técnicas/estornos em `spotRows`, adicionar `lte(date, t)` em `netThirdParty`, validar arquivamento/datas em `syncGroupLink`.
  - `PATCH /cards/:id`: usar `gt`, validar `closingDate <= dueDate` e reposicionar itens quando `closingDayGoesToNext` mudar.

*Critérios de conclusão da Fase 19:* todos os testes de regressão novos passando em `packages/core` e `apps/api` (incluindo `consistency.test.ts` ampliado para Compromissos, Alertas, Resumos e `propertyWorstCase`), backup externo rodando e validado.

---

### Fase 20 — Confiabilidade, precisão e velocidade da IA local (P1)

- [x] **20.1 Precisão numérica, contexto e ferramentas do assistente**
  - Criar `formatAmountsForAi` (strings explícitas `"R$ X,XX"`) para `summarizeInsights` (`jobs/summaries.ts`, `insights/routes.ts`, `catchup/routes.ts`); checar `dedupeKey` **antes** de chamar Ollama.
  - `POST /assistant/ask-stream`: extrair mês nomeado/`YYYY-MM`, `kind` (`income`/`expense`) e deltas de `simulate_scenario` antes do prefetch; substituir slice bruto de JSON por resumo compacto estruturado.
  - Elevar `numCtx` para `4096` (ou orçamento explícito de tokens) em `assistant/routes.ts`.
  - Trocar `-28` por `endOfMonth` em `assistant/tools.ts` e `insights/service.ts`.
  - Trocar `.parse()` por `.safeParse()` em `executeAssistantTool` com fallback gracioso para o LLM.
  - Filtrar `!isSystem` e estornos/reembolsos em SQL em `get_top_expenses`, `insights/service.ts`, `recurrences/ai-review` e `debts/ai-advice`.
  - Permitir que `instant`, `fast_tool` e `propose_action` funcionem mesmo com `AI_PROVIDER=none`.
- [x] **20.2 Fila de prioridade no Ollama, lotes de importação e validação**
  - Criar fila de prioridade em processo (concorrência `1`): **Alta** (chat, comprovante, quick-entry) antes de **Baixa** (importação em lote, resumos), com abort entre chunks ao cancelar/reenviar importação.
  - Validar `rawImportSuggestionsSchema` item a item (não descartar lote de 10 por 1 campo longo) e checar `matchedCat.kind === line.type` em `suggestImportLines` e `quick-entry`.
  - Adicionar `{ timeout }` em `renderPdfPagesToJpegBase64` (`pdftoppm`), corrigir `BALANCE_DESC_RE` (acento) e limitar polling de `ImportPage.tsx` + fallback real quando `RUN_JOBS=false`.
- [x] **20.3 Memória individual real, ações multi-turno e guardrails**
  - Injetar `userMemories` em seção dedicada em `suggestImportLines` (nunca cortadas pelo `slice(0, 30)`); filtrar categorias ativas em `ai-import` e `quick-entry`; parar de duplicar `rule_note` de `categoryRules`; corrigir TOCTOU/teto de 50 (rotação LRU para `learned`), mascaramento PII completo e adicionar editar/ativar memória na UI.
  - Migração `0035`: coluna `proposed_action jsonb` em `ai_messages`; mesclar turnos seguintes em `buildProposedActionReply` e alinhar `LAST_ASKED_REMINDER_RE`.
  - `ActionConfirmCard`: exibir/editar `installments` (valor total vs parcela), corrigir `status: 'settled'` em data futura, bloquear transferência para mesma conta com aviso, e links pós-salvar com `?cartao=`/`?mes=`.
  - Refinar `parseQuickEntry`/`parseReminderFromText` (priorizar `R$`/`reais`, não tratar pagamento a terceiro como transferência própria, preservar preposições no meio, não sobrescrever data determinística, `"05/01"` em dezembro → próximo ano, `installments > 1` escolhe cartão, alinhar teto `420` vs `48`).
  - Refinar guardrails (falso positivo *"Como excluo..."*, perguntas com números), ampliar `INTERNAL_LEAK_PATTERNS`, evitar concatenar fallback sobre streaming parcial, adicionar `try/catch` interno no streaming, `AbortController` no `AssistantContext`, e remover `provider`/`model` de `GET /api/ai/status` (com `staleTime`).
  - Alinhar `GET /catch-up/summary-ai` com `GET /catch-up` (com cache curto e sanitização).

*Critérios de conclusão da Fase 20:* testes unitários/integração cobrindo centavos→reais, mês nomeado, simulação, fila de prioridade (chat não estoura timeout durante importação), memórias injetadas mesmo com >30 transações, `kind` compatível e ações multi-turno persistidas.

---

### Fase 21 — Polimento de UX/UI, cache reativo, mobile e consistência (P1/P2)

- [x] **21.1 Cache reativo unificado (`apps/web/src/lib/queries.ts`)**
  - Expandir `useInvalidateMoney()` (ou `useInvalidateFinance()`) para invalidar `cards`, `budgets`, `reports`, `commitments`, `goals`, `insights`, `couple` e `consolidated`; invalidar `debts` ao confirmar/editar/excluir lançamento; incluir `transactions` em `balanceCheck`.
- [x] **21.2 Correções CSS, z-index e responsividade**
  - Trocar as 17 ocorrências de `.form__actions` por `.form-actions` e `.check` por `.toggle`.
  - Renderizar painel/backdrop do `SelectMenu` em React Portal (`document.body`) para eliminar aprisionamento de z-index.
  - Alinhar breakpoint desktop do `.assistant-fab` para `@media (min-width: 1024px)` e ajustar `padding-bottom` mobile em `.app__main` e posição de `.toast`.
  - Trocar `--danger` por `--expense` em `.chat-clear-btn:hover`, deduplicar `.swatches`/`.swatch`, ajustar ARIA em abas e melhorar layout de caixinhas em `360px`.
  - Reduzir redundância de botões do Assistente na Home e atualizar dica de importação em `More.tsx` (incluindo PDF/imagem).
- [x] **21.3 Navegação, filtros e fluxos principais**
  - **Faturas com itens de terceiros:** exibir claramente **Total da fatura (banco)**, **Terceiros** e **Sua parte** (total descontando terceiros) em Cartões, Compromissos e Início (pedido do Samuel em 30/12/2026).
  - `TransactionsPage`: sincronia bidirecional com URL; filtros **Sem categoria**, **Terceiros** e **Reembolsos**; filtro `transfer` no servidor; totais coerentes com Início/Relatórios; corrigir `categoryReportHref` para `'none'`/`Outras`.
  - `CardsPage`: `CardTile` usando `referenceMonth`; resetar `alreadyReflectedInBalance` ao voltar data; corrigir corrida de `accountId`; `PlanPage` com linhas clicáveis, status por parcela, `back` respeitando origem e clamp de antecipação.
  - `ImportPage`: ocultar/desabilitar categoria quando `specialKind` ativo; botão rápido inline para criar caixinha sem perder prévia; filtros rápidos na lista.
  - `CatchUpPage`: exibir erros de mutação, alinhar contagem `stale` vs `daysStale` e incluir `variableEntries` na lista de motivos.
  - `ReportsPage`/`BarChart`: respeitar "Ocultar valores" no eixo Y, toque mobile nas barras, dívidas clicáveis, barras coloridas por categoria.
  - `PlanningPage`: corrigir link de atrasados (`?atrasados=1`).
  - `RecurrencesPage`: corrigir `?descricao=` → `?desc=`.
  - `GoalsPage`, `BudgetsPage`, `InsightsPage`, `RemindersPage`: adicionar estados de erro, confirmações de exclusão, `disabled` em submits, `IntegerInput` e datas em português.
  - `EditEntryPage`: aguardar `cards.isPending` e preservar origem no retorno.
  - Migrar `<select>` nativos restantes para `SelectMenu` em ondas (prioridade: `TransactionsPage`, `EntryForm`, `CardsPage`, `CommitmentsPage`, `PlansPage`, `ActionConfirmCard`, `AppLayout`).

*Critérios de conclusão da Fase 21:* verificação visual em desktop (`1280px`), tablet (`768px`) e celular (`360px–430px`) nos fluxos críticos, sem sobreposição de FAB/bottom-nav/SelectMenu, e build/testes verdes.

---

### Fase 22 — Performance do banco, retenção e novas ideias (P2/P3)

- [x] **22.1 Performance, índices e retenção**
  - Eliminar hotspots N+1: cache de `cardLedger` por `cardId` em `GET /installment-plans`, remover `UPDATE`s de dentro de leituras (`cardLedger`), batch `inArray` em `debts`/`reports`/`assistant`, reduzir queries em `racha` e `import/preview`.
  - Migração `0036`: índice parcial `transactions (space_id, date) WHERE deleted_at IS NULL AND status = 'planned'` e índice parcial em `transactions (invoice_payment_id) WHERE invoice_payment_id IS NOT NULL`.
  - Corrigir paginação de `GET /transactions?overdue=true` com data de corte exata (`pastDueCutoffDate`) em SQL.
  - Job/rotina de retenção para `ai_import_batches` antigos e paginação em `GET /assistant/conversations` / `:id`.
- [x] **22.2 Novas ideias propostas para priorização do Samuel**
  1. [x] **Painel "Terceiros em trânsito"** (`/terceiros`, `GET /reports/third-party`, `summarizeThirdParty` no core): quanto você pagou por cada pessoa, quanto já devolveu e o saldo líquido pendente.
  2. [x] **Assistente de "Faxina de Categorias" (em 1 clique)** (`/faxina`, `GET /transactions/cleanup`): lançamentos sem categoria (com sugestão por regra/histórico) e reembolsos sem vínculo (±45 dias) para revisão em 1 toque.
  3. [x] **Hero da Home com "Disponível vs. Guardado"** (`accounts.is_reserve` + migração `0037`, `splitAvailableAndReserved`): separa saldo livre de caixinhas, poupança, investimentos e contas correntes marcadas como reserva/rendimento.
  4. [x] **Simulador Conversacional completo** (`simulate` fast-path determinístico): compras parceladas (*"E se eu comprar um sofá de R\$ 2.400 em 10x?"*) e amortização extra de dívidas SAC/Price (*"E se eu amortizar R\$ 1.000 no imóvel?"*) comparando antes e depois.
  5. [x] **Ritual "Fechamento do Mês"** (`/fechamento`, `GET /month-close`, `evaluateMonthClose` no core): checklist guiado em 4 passos + convite na Home nos dias 1–5.
  6. ~~**Indicador de saúde do Backup local e externo**~~ — *descartado da UI a pedido do Samuel (monitoramento mantido apenas no servidor/logs).*

---

## 5. Ordem recomendada de execução

1. **Imediato (mesmo dia):** Desbloqueio do `restic` + execução do `backup.sh` + verificação do Google Drive.
2. **Sprint 1 (Fase 19):** `19.1` → `19.2` → `19.3` → `19.4` (estabilidade, segurança e números 100% confiáveis).
3. **Sprint 2 (Fase 20):** `20.1` → `20.2` → `20.3` (IA rápida, precisa, sem timeout e memória funcionando de fato).
4. **Sprint 3 (Fase 21):** `21.1` → `21.2` → `21.3` (UX fluida, mobile impecável e cache sempre atualizado).
5. **Sprint 4 (Fase 22):** `22.1` + seleção das ideias de `22.2` escolhidas pelo Samuel.
