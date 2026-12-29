# Plano de Execução — Fases 17 e 18 (UX "Colocar em dia", Movimentações Especiais na UI e IA Pessoal)

Documento de acompanhamento para manter continuidade entre sessões e assistentes de IA.

## Fase 17 — Polimento de UX, Fluxo "Colocar em dia" e Movimentações Especiais na UI

- [x] **17.1 Fatura antiga em `/importar` + retorno guiado para `/em-dia`** (`feat/catchup-return-flow`)
  - Seletor "Fatura de" em `ImportPage.tsx` ampliado para os últimos **12 meses**, sempre incluindo `initialMonth` da URL (ex.: `2026-06`) e opção de mês livre (`<input type="month">`).
  - Suporte a `?retorno=` (somente caminho interno começando com `/`) em `ImportPage.tsx` e `CardFormPage.tsx`, voltando automaticamente ao passo certo do `/em-dia` (invalidando `['catch-up']`).
  - Em `CatchUpPage.tsx`: resumo visual no topo do que ainda falta por categoria (`Faturas`, `Contas`, `Vencidos`, `Variáveis`) e botão **"Ver fatura"** em cada fatura pendente para permitir inspecionar/corrigir sem precisar importar o arquivo.
- [x] **17.2 Movimentações especiais na UI + pré-preenchimento de fixas + revisão CSS** (`feat/ux-special-movements`)
  - Classes oficiais em `apps/web/src/styles/app.css`: `.inline-bar`, `.ai-badge`, `.chat-*`, `.home-shortcuts`, `.pattern-row`.
  - Alinhamento e espaçamentos revisados em `InsightsPage.tsx`, `AssistantPage.tsx`, `EntryPages.tsx`, `ImportPage.tsx` e `CatchUpPage.tsx`.
  - Seletor de **despesa original** ao lançar/editar **Reembolso** em `EntryForm.tsx` / `EntryPages.tsx` (enviando `reimbursesTransactionId`).
  - Seletor de **Natureza especial** nas linhas de extrato de conta em `ImportPage.tsx` (`Comum`, `Reembolso`, `Terceiro em trânsito`, `Empréstimo concedido`, `Empréstimo recebido`) enviando `specialAction` no commit.
  - Botão **"Criar fixa"** em `InsightsPage.tsx` pré-preenchendo `/fixas/nova` (`RecurrenceFormPage.tsx`).

## Fase 18 — IA Pessoal: Memória Individual, Chat Persistente, Visão, Push e Orçamentos

- [x] **18.1 Memória e aprendizado individual da IA por `(space_id, user_id)`** (`feat/ai-memory`)
  - Migração `0033_ai_memories_and_chat.sql`: `ai_memories`, `ai_conversations`, `ai_messages` (todas com `DEFAULT gen_random_uuid()`).
  - CRUD em `/api/spaces/:spaceId/ai/memories` estritamente isolado por `(space_id, user_id)` — seguro inclusive em espaços compartilhados.
  - Aprendizado automático deduplicado ao salvar regra ou confirmar natureza especial na importação (com mascaramento PII).
  - Injeção controlada das memórias ativas do usuário no `ai-import` e no system prompt do assistente.
- [x] **18.2 Chat persistente, aba Memória, atalhos na Home e orientação IA no `/em-dia`** (`feat/ai-chat-persistence`)
  - Persistência de conversas em `/assistente` (`GET/DELETE /assistant/conversations`, histórico salvo em `POST /assistant/ask`).
  - Abas **Conversa** e **Memória da IA** em `AssistantPage.tsx`.
  - Atalhos rápidos **Assistente IA** e **Análises e simulador** na `Home.tsx`.
  - Botão opcional **"Orientação da IA"** em `/em-dia` (`GET /catch-up/summary-ai`).
- [x] **18.3 Leitura de comprovantes Pix e cupons fiscais por imagem (visão local `qwen3.5:4b`)** (`feat/ai-vision-receipts`)
  - Teste real de visão no `finapp-ollama` antes de ativar: `37,7 s` (com carga do modelo), `3,68 GiB / 6 GiB` RAM, 4/4 campos exatos.
  - `parseReceiptImage` em `AiProvider` (`ollama.ts` usando `images: [base64]`, `think: false`, `num_ctx: 4096`, Zod).
  - Rota `POST /quick-entry/parse-image` + botão **"Comprovante"** em `/lancar` com redimensionamento no browser (máx. 1024 px, JPEG 0.82).
- [x] **18.4 Sugestão inteligente de orçamentos + resumo push enriquecido com IA** (`feat/ai-budgets-push`)
  - `suggestBudgets` em `packages/core/src/insights` + `GET /budgets/suggestions` + UI em `BudgetsPage.tsx`.
  - Frase opcional curta da IA nos resumos semanal/mensal de push (`apps/api/src/jobs/summaries.ts`, fallback silencioso).
- [x] **18.5 Testes completos, documentação final, push e deploy seguro em produção**
  - Suite CI local verde (`format:check`, `lint`, `typecheck`, `test`, `build`).
  - Backup + rollback tag + subida de `api` + `ollama` com validação da migração `0033`.
