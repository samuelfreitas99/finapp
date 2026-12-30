# Fase 15 — IA Local do FinApp

Acompanhamento completo da implementação da inteligência artificial local, gratuita e privada do FinApp (ver [ADR-024](decisoes.md#adr-024-ia-local-opcional-via-ollama-qwen354b)).

## Status das etapas

- [x] **15.1 Infraestrutura Ollama + benchmarks reais no servidor** (`feat/ai-infra-ollama`)
- [x] **15.2 Camada de provedor de IA desacoplada** (`feat/ai-provider`)
- [x] **15.3 Inteligência financeira estrutural: reembolsos, terceiros e empréstimos** (`feat/financial-movements`)
- [x] **15.4 Categorização e classificação assistida na importação e atualização retroativa** (`feat/ai-import-assist`)
- [x] **15.5 Reconhecimento de recorrências variáveis, análise comportamental e simulações** (`feat/ai-insights`)
- [x] **15.6 Lançamento por linguagem natural** (`feat/quick-entry`)
- [x] **15.7 Assistente financeiro conversacional com ferramentas controladas** (`feat/ai-assistant`)
- [x] **15.8 Importação inteligente de extratos em PDF** (`feat/pdf-import`)
- [x] **15.9 Testes completos, documentação final, deploy e ativação da IA**

## Ambiente do servidor (baseline medido em 28–29/12/2026)

- **CPU:** Intel Core i5-12400 (6 núcleos / 12 threads, sem GPU dedicada — inferência 100% em CPU)
- **RAM:** 15,3 GiB total, ~5,4 GiB em uso, ~9,9 GiB livres antes do Ollama
- **Disco:** 914 GB (586 GB livres em `/srv`)
- **Serviços vizinhos preservados:** `finapp-api` (~74 MiB), `finapp-db` (~57 MiB), `finapp-backup` (~126 MiB), `jellyfin` (~330 MiB), `centralsuporte_*` (~242 MiB), `volei-draft-app` (~99 MiB) e demais containers do host.

## Serviço instalado (`finapp-ollama`)

- Imagem: `ollama/ollama:latest` (Ollama `0.40.26`)
- Profile no Compose: `ai` (`docker compose -f infra/docker-compose.yml --profile ai up -d ollama`)
- Rede: **apenas rede interna** (`finapp-prod_default`, acessível pela API em `http://ollama:11434`). **Sem porta publicada no host ou internet** (confirmado via `ss -tlnp`).
- Persistência: volume nomeado `finapp-prod_ollama_data` em `/root/.ollama`.
- Reinicialização: `restart: unless-stopped`.
- Limites: `cpus: '4.0'`, `mem_limit: 6g`, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_KEEP_ALIVE=10m`, `OLLAMA_NO_CLOUD=1`.
- Padrão no código e `.env.example`: **`AI_PROVIDER=none`** (IA opcional e desligada por padrão).

## Resultados dos benchmarks reais no servidor

Todos os testes rodaram dentro da rede interna `finapp-prod_default` via `/api/chat` com `temperature: 0`. Para os modelos Qwen 3.5 (thinking), foi passado `think: false` para reduzir latência em CPU.

| Modelo | Tamanho | Warm-up | PT-BR financeiro | 15 linhas (acurácia / tempo) | Lote 30 linhas (itens / tempo) | Mov. especiais (acurácia / tempo) | Tool calling (acurácia / tempo) | NL amountCents |
|---|---:|---:|---|---:|---:|---:|---:|---:|
| `qwen2.5:3b` | 1,9 GB | 4,2 s | OK (3,9 s) | 8/15 (53%) · 44,8 s | 30/30 · 83,4 s | 5/8 (63%) · 25,5 s | 2/2 · 14,9 s | 3/3 (kind 1/3) |
| `qwen3.5:2b` (`think: false`) | 2,7 GB | 36,0 s | OK (9,2 s) | 0/15 (0%) · 69,7 s | 27/30 · 108,3 s | 4/8 (50%) · 35,2 s | 2/2 · 32,1 s | 3/3 (kind 1/3) |
| **`qwen3.5:4b` (`think: false`)** | **3,3 GB** | 53,0 s | OK (10,6 s) | **15/15 (100%)** · 62,1 s | **30/30 (100%)** · 122,2 s | **8/8 (100%)** · 31,1 s | **2/2 (100%)** · 43,3 s | 3/3 (kind 1/3*) |

\* Em teste adicional do `qwen3.5:4b` com definições explícitas de `kind` no system prompt:
- **Lote de 10 linhas:** `37,5 s` (`5,7 tok/s`), JSON 100% válido, 9/10 exato (Vivo Fibra → Assinaturas).
- **Linguagem natural:** `9,6 s`, acertou `kind: "expense"`, `amountCents: 5290`, `description: "Mercado"`.

### Consumo de recursos com `qwen3.5:4b` carregado

- `finapp-ollama`: pico **4,74 GiB** (`anon` ~4,55 GiB + page cache ~0,3 GiB) e **400% CPU** (teto exato de 4 núcleos).
- Por causa da memória anônima próxima de 5 GiB, o `mem_limit` foi ajustado de `5g` para **`6g`**, dando folga confortável (~1,2 GiB) contra OOM sem comprometer os demais serviços do servidor.
- `finapp-api` (`0,12% CPU`, `73 MiB`), `finapp-db` (`3,0% CPU`, `57 MiB`) e `jellyfin` (`0,01% CPU`, `330 MiB`) permaneceram estáveis.

### Modelo escolhido e justificativa

**`qwen3.5:4b` (com `think: false` e `num_ctx: 4096`)**:

- Única opção testada com **100% de acurácia** em descrições bancárias brasileiras (15/15), movimentações especiais (8/8: transferência própria, terceiros em trânsito, empréstimo concedido/recebido, devolução, reembolso, estorno e salário) e tool calling (2/2).
- `qwen3.5:2b` teve desempenho muito inferior (0/15 na classificação) e `qwen2.5:3b` ficou apenas em 8/15 e 5/8.
- Para lotes de importação em segundo plano (`pg-boss`), dividimos em pacotes de **10 linhas por chamada** (~35–40 s cada), mantendo cada requisição confortável dentro do timeout.
- Os modelos descartados (`qwen3.5:2b` e `qwen2.5:3b`) foram removidos do volume para economizar ~4,6 GB de disco.

## Comandos de manutenção

```bash
# Subir ou atualizar o serviço Ollama (somente rede interna)
docker compose -f infra/docker-compose.yml --profile ai up -d ollama

# Listar modelos instalados
docker exec finapp-ollama ollama list

# Baixar/atualizar o modelo oficial
docker exec finapp-ollama ollama pull qwen3.5:4b

# Conferir uso de CPU/RAM
docker stats --no-stream finapp-ollama finapp-api finapp-db

# Logs do serviço
docker logs --tail 50 finapp-ollama

# Confirmar que a porta 11434 NÃO está publicada no host
ss -tlnp | grep 11434 || echo "OK: porta interna apenas"

# Desligar completamente a IA (app segue 100% funcional)
# Definir AI_PROVIDER=none em infra/.env e reiniciar a api
docker compose -f infra/docker-compose.yml up -d api
```

## Arquivos modificados (Etapa 15.1)

- `infra/docker-compose.yml` — serviço `ollama` (`profiles: ['ai']`), volume `ollama_data`, envs `AI_*` na `api`
- `infra/.env.example` — variáveis `AI_PROVIDER`, `AI_URL`, `AI_MODEL`, `AI_TIMEOUT_MS`
- `apps/api/src/config.ts` — leitura validada com Zod de `ai` (default `provider: 'none'`)
- `apps/web/src/pages/legal/LegalPages.tsx` — atualização da política de privacidade (IA local opcional)
- `docs/decisoes.md` — ADR-024
- `docs/fase-15-ia.md` — este acompanhamento

## Resumo de entregas das Etapas 15.2–15.8

- **15.2 (`6e7a1ce`):** `apps/api/src/ai/` (`provider.ts`, `none.ts`, `ollama.ts` com `think: false` e `num_ctx: 4096`, `redact.ts`, `schemas.ts`, `constants.ts`, `index.ts`), `packages/shared/src/schemas/ai.ts`, `GET /api/ai/status`, `provider.test.ts` (6/6).
- **15.3 (`a2d88b4`):** migração `0031_special_movements.sql` (categorias técnicas `reimbursement` e `third_party`, colunas `reimburses_transaction_id` e `linked_transaction_id`), abatimento líquido em `totalsByMonth`, neutralização patrimonial de terceiros em `reports/net-worth`, classificador determinístico ampliado, suporte em `transactions`, `import/commit` e `EntryForm`, `special-movements.test.ts` cobrindo os 5 exemplos do usuário.
- **15.4 (`3912883`):** migração `0032_ai_import_batches.sql`, `apps/api/src/db/schema/ai.ts`, job `ai-import-suggest` em `apps/api/src/jobs/ai-import.ts` (pacotes de 10 linhas, mascaramento PII), `GET /import/suggestions/:batchId`, polling + selo `"Sugestão da IA"` em `ImportPage.tsx`, `ai-import.test.ts` (idempotência + isolamento de espaço).
- **15.5 (`6cd858c`):** `packages/core/src/insights/`, `packages/shared/src/schemas/insights.ts`, `apps/api/src/modules/insights/`, tela `/analises` (`InsightsPage.tsx`) com padrões recorrentes variáveis (sem auto-criação), alertas comportamentais e simulador "E se…".
- **15.6 (`4cb1096`):** `packages/core/src/quick-entry/`, `packages/shared/src/schemas/quick-entry.ts`, `apps/api/src/modules/quick-entry/`, barra de linguagem natural em `/lancar` (`EntryPages.tsx`) com parser determinístico primeiro e IA como reserva.
- **15.7 (`d23493f`):** `packages/shared/src/schemas/assistant.ts`, `apps/api/src/modules/assistant/` (8 ferramentas somente-leitura escopadas por `space_id`, zero SQL arbitrário), tela `/assistente` (`AssistantPage.tsx`) com perguntas rápidas, chips de ferramentas e fallback limpo quando desligada/indisponível.
- **15.8 (`626e07a`):** `unpdf` (bundle CJS single-file verificado), `packages/core/src/import/pdf.ts`, `apps/api/src/modules/import/pdf-extract.ts`, `format: 'pdf'` em `POST /import/preview` (parser determinístico + IA reserva), suporte `.pdf` em `ImportPage.tsx`, `pdf.test.ts` e `pdf-import.test.ts`.

## Evolução — Fase 18 (Visão local, memória individual e chat persistente)

### Benchmark real de visão (`qwen3.5:4b`, comprovante Pix sintético, 29/12/2026)

- Imagem PNG sintética `432×288` (`COMPROVANTE PIX`, `VALOR: R$ 47,50`, `PADARIA CENTRAL`, `DATA: 29/12/2026`, `BANCO: NUBANK`) enviada de `finapp-api` para `http://ollama:11434/api/chat` com `think: false`, `num_ctx: 4096`, `num_predict: 320`.
- **Latência:** `37,7 s` (incluindo carga do modelo em CPU; `165` tokens de entrada, `56` de saída).
- **Acurácia:** **4/4 campos exatos** (`valor: 47.5`, `data: "2026-12-29"`, `banco: "Nubank"`, `estabelecimento: "Padaria Central"`).
- **Memória:** `3,68 GiB / 6 GiB` (`61,37%`), `293% CPU` — folga confortável dentro de `mem_limit: 6g`.

### Resumo de entregas da Fase 18

- **18.1 (`b862193`):** migração `0033_ai_memories_and_chat.sql` (`ai_memories`, `ai_conversations`, `ai_messages` com `DEFAULT gen_random_uuid()`), CRUD `/api/spaces/:spaceId/ai/memories` isolado por `(space_id, user_id)`, aprendizado automático deduplicado e mascarado (PII) na importação, injeção controlada no `ai-import` e no assistente.
- **18.2 (`84c3992`):** histórico persistente de conversas no `/assistente` (`GET/DELETE /assistant/conversations`), aba **Memória**, atalhos rápidos na Home (`Assistente IA` e `Análises e simulador`) e botão opcional **"Orientação da IA sobre o que falta"** em `/em-dia` (`GET /catch-up/summary-ai`).
- **18.3 (`889e065`):** `parseReceiptImage` em `AiProvider` (`ollama.ts` com `images: [base64]`, `think: false`, `num_ctx: 4096`, Zod), `POST /quick-entry/parse-image` (retorna apenas prévia; `400 ai_disabled` / `400 receipt_unreadable`), redimensionamento no cliente (`<canvas>`, máx. 1024 px JPEG 0.82) e botão **Comprovante** em `/lancar`.
- **18.4 (`5fd5ee2`):** função pura `suggestBudgets` em `packages/core/src/insights` (categorias com ≥ 2 dos últimos 3 meses, média +5% arredondada para cima em R$ 10), `GET /budgets/suggestions`, UI **"Sugerir limites"** em `BudgetsPage.tsx`, e enriquecimento opcional de 1 frase curta nos resumos semanal/mensal de push (`apps/api/src/jobs/summaries.ts`, fallback silencioso).

### Otimização de velocidade, guardrails e UX do chat (29/12/2026)

- **Ollama tuning (`infra/docker-compose.yml`):** `OLLAMA_KEEP_ALIVE=30m` (reduz recargas a frio), `OLLAMA_FLASH_ATTENTION=1` e `OLLAMA_KV_CACHE_TYPE=q8_0`.
- **Fast-paths e guardrails (`apps/api/src/modules/assistant/guardrails.ts`):**
  - Bloqueio imediato de prompt injection, comandos de servidor, SQL, credenciais, probes de modelo (`qwen`/`ollama`) e acesso a dados de terceiros.
  - Redirecionamento educado para perguntas claramente fora de escopo (receitas, código, esportes, clima, etc.).
  - Respostas instantâneas (<5 ms) para saudações, agradecimentos, ajuda e 4 intenções frequentes (`saldo`, `faturas`, `maiores despesas`, `resumo do mês`) usando dados determinísticos reais.
  - Roteamento inteligente de ferramentas (1–4 em vez de todas as 8), histórico limitado a 6 turnos e `num_ctx: 2048` / `maxTokens: 420` nas chamadas ao LLM.
  - Sanitização defensiva removendo eventuais vazamentos de nomes internos de modelo/ferramentas.
- **UX do chat (`AssistantPage.tsx`, `format-message.tsx`, `AppLayout.tsx`, `Home.tsx`):** renderizador Markdown seguro (sem `dangerouslySetInnerHTML`), indicador `Online`/`Indisponível` sem expor modelo interno, avatar, horários, indicador de digitação animado, auto-scroll, composer fixo, atalho **Assistente** no topo/sidebar e cards em destaque logo abaixo do saldo na Home.

### Super otimização, streaming SSE, chat flutuante e PDF Caixa/Mercado Pago (29/12/2026)

- **Hardware dedicado (`infra/docker-compose.yml`):** `cpus: '6.0'` (6 núcleos físicos) e `mem_limit: 7g` no `finapp-ollama`.
- **Atalhos instantâneos ampliados (`guardrails.ts`):** além de saldo, faturas, maiores despesas e resumo do mês, agora também responde instantaneamente comparativo com mês passado, projeção de saldo, dívidas/empréstimos e alertas/recorrências.
- **Pré-busca + Streaming SSE (`POST /assistant/ask-stream`, `ollama.ts#chatStream`):** perguntas abertas fazem pré-busca determinística em paralelo em 1 rodada (eliminando round-trip de tool calling) e entregam tokens progressivamente via SSE.
- **Chat global em segundo plano (`AssistantProvider` + `FloatingAssistant` + `ChatPanel`):** estado acima das rotas (permite navegar enquanto o assistente responde, avisa com toast e badge ao concluir), caixa flutuante responsiva (card `390×580` no desktop e bottom sheet `82dvh` no celular), sidebar de conversas no desktop e contraste WCAG corrigido com variáveis de `tokens.css`.
- **Feedback universal (`AiLoadingBanner`):** cronômetro ao vivo e status acessível em importação/PDF, comprovantes, lançamento por texto, orientação em `/em-dia`, resumo em `/analises` e sugestões em `/orcamentos`.
- **Parser PDF aprimorado (`packages/core/src/import/pdf.ts`):** suporte a linhas de 2 colunas `<valor> D/C <saldo> D/C` (Caixa, BB, Itaú — extrai `amount` e `ledgerBalance` separados) e faturas em PDF (Mercado Pago com `DD/MM` e parcelas `2/6`), ignorando linhas de resumo. Fluxo em `/importar` e `/em-dia` agora inclui botão **"Importar outro mês / arquivo"** e orientação explícita para PDFs mensais sem duplicidade.

### Fatura PDF invertida + badges clicáveis + histórico popover + ações no chat (29/12/2026)

- **Inversão de sinal em fatura PDF (`pdf.ts`, `import/routes.ts`, `ImportPage.tsx`):** `parseBrazilianPdfStatement` agora aceita `{ invert }`; faturas de cartão em PDF entram automaticamente com `invert: true` (compras como despesa, categorias de despesa e detecção de parcelamentos), e o toggle **"Inverter os sinais"** fica visível também para PDF.
- **Badges clicáveis + continuidade + ortografia PT-BR (`ChatPanel.tsx`, `assistant-context.tsx`, `assistant/routes.ts`):** selos de fontes viraram links diretos para `/`, `/relatorios`, `/lancamentos`, `/cartoes`, `/planejamento`, `/dividas` e `/analises`; o `<select>` nativo foi substituído por popover estilizado **Histórico** com continuidade automática da última conversa; prompts reforçados para PT-BR correto preservando a grafia exata do usuário.
- **Ações conversacionais com confirmação (`ActionConfirmCard.tsx`, `guardrails.ts`, `quick-entry/routes.ts`):** frases como *"Gastei 52,90 no mercado hoje pelo Nubank"* e *"Me lembre de pagar o aluguel amanhã"* geram um card editável dentro do chat (`create_entry` / `create_reminder`) — nada é gravado sem o clique explícito em confirmar.

### Ações naturais, continuação multi-turno, histórico e selos no “Colocar em dia” (29/12/2026)

- **Parser natural de datas e descrições (`packages/core/src/quick-entry/index.ts`):** corrigido bug de `clampDay` (que já retornava `YYYY-MM-DD` e era concatenado novamente em datas `DD/MM` e `dia DD`), adicionado suporte a `amanhã` / `depois de amanhã`, remoção completa de expressões de data (`dia 27/12`, `dia 10`) e nomes de conta/cartão combinados (insensível a acentos) para não gerar descrições sujas como `"Dia / nubank"`; quando falta descrição, retorna `description: ''` com `'description'` em `missingFields`.
- **Intenções informais e continuação multi-turno (`guardrails.ts`, `assistant/routes.ts`, `quick-entry/routes.ts`, `ActionConfirmCard.tsx`):** entende pedidos incompletos como *"Crie um lembrete"* e *"Quero lançar uma despesa"* sem exigir título/valor/data, usa `lastAssistantMessage` para continuar o fluxo quando o usuário responde (*"Pagar a internet dia 10"*), evita chamada desnecessária ao LLM quando o valor já foi reconhecido (`skipAiIfAmountKnown`), e usa `useId()` + placeholders no card de confirmação.
- **Gestão do histórico de conversas (`assistant/routes.ts`, `assistant-context.tsx`, `ChatPanel.tsx`, `AssistantPage.tsx`):** listagem ampliada para 30 conversas (nunca apagadas automaticamente), data relativa curta (`Hoje`, `Ontem`, `dd/mm`) e rota `DELETE /assistant/conversations?keepId=` com botão **"Limpar antigas"**.
- **Selos de importação e orientação em `/em-dia` (`catchup/index.ts`, `catchup.ts`, `catchup/routes.ts`, `CatchUpPage.tsx`):** informa `importedItemsCount`/`lastImportedAt` por fatura e `lastImportedDate`/`lastImportedAt` por conta a partir de `transactions.import_key`, exibe selos verdes (`Fatura importada` / `Extrato importado até ...`), renomeia o link para **"Reimportar fatura"**, inclui card explicativo no Passo 2 (pular `"Paguei tudo"` quando for importar extrato no Passo 3) e expõe o checkbox de baixa histórica (`alreadyReflectedInBalance`) no pagamento inline de faturas anteriores à `initial_date` da conta.

### PDF em imagem da Caixa, prints de extrato, conciliação reforçada e IA em Dívidas/Fixas (29/12/2026)

- **Leitura de PDFs em imagem e colunas coladas (`infra/Dockerfile`, `pdf-extract.ts`, `pdf.ts`, `ollama.ts`, `import/routes.ts`, `ImportPage.tsx`):**
  - `poppler-utils` (`pdftoppm`) adicionado à imagem de produção (`node:22-alpine`).
  - `extractPdfTextFromBase64` agora reconstrói linhas por coordenada Y/X via `extractTextItems` (separando colunas coladas como `07/11/2026JUROS483,63D`).
  - `parseBrazilianPdfStatement` captura `Saldo atual/final/do dia/disponível` como `ledgerBalance`, suporta layout multilinha da Caixa e sinais `483,63-`, `483,63D`, `(483,63)`.
  - Novo método `extractPdfImageRows` no provedor de IA (`ollama.ts`): para PDFs sem camada de texto (como `comprovante*.pdf` do app da Caixa), a API renderiza até 3 páginas via `pdftoppm` em JPEG e extrai as linhas com visão local; também suporta envio direto de **prints/imagens** (`format: 'image'`, redimensionados no cliente para máx. 1280 px). `IMPORT_MAX_CHARS` ampliado para 4 MB e `BODY_LIMIT` para 5 MB.
- **Conciliação de cofrinhos, fixas e financiamentos (`classify.ts`, `import/index.ts`, `import/routes.ts`):**
  - `RESERVE_RE` ampliado para `dinheiro reservado`, `reserva(s)`, `poupança integrada`, `aplicação/resgate automático`, `transferência para cofrinho/caixinha/reserva`.
  - `DEBT_RE` ampliado para `juros (de) obra`, `evolução de obra`, `prestação/débito habitacional`, `caixa habit`, `financiamento`, `SFH`/`SFI`, `amortização`.
  - `reconcileStatement` agora aceita tolerância de **±60%** para parcelas de dívida/financiamento (`isDebt`, ex.: Juros de Obra) e dá bônus leve de desempate por sobreposição de palavras na descrição.
- **IA sob demanda em Financiamentos e Fixas (`debts/routes.ts`, `DebtPage.tsx`, `recurrences/routes.ts`, `RecurrencesPage.tsx`):**
  - `GET /debts/:id/ai-advice`: compara exatamente via `amortizeExtra` (10% do saldo ou mín. R$ 1.000) o ganho de **reduzir prazo × reduzir parcela**, comprometimento da renda e resumo opcional da IA.
  - `GET /recurrences/ai-review`: detecta recorrências ainda não cadastradas (`detectRecurringPatterns`, com link pré-preenchido para `/fixas/nova`) e desvios >15% em fixas ativas, com resumo opcional da IA.

### OCR Tesseract para PDF da Caixa e conciliação entre contas (29/12/2026)

- **Diagnóstico real (`comprovante2026-12-29_120813.pdf`):** o PDF da Caixa era 100% rasterizado (0 itens de texto) e a visão do LLM retornava `SALDO DIA 0,00` junto das linhas válidas, fazendo `rawPdfRowsSchema.safeParse` descartar o array inteiro (`resposta JSON da IA inválida`).
- **Tesseract OCR + parser Caixa (`infra/Dockerfile`, `pdf-extract.ts`, `pdf.ts`, `schemas.ts`):**
  - Instalados `tesseract-ocr` e `tesseract-ocr-data-por` no runtime Alpine; nova `extractPdfTextViaOcr` (`pdftoppm -png -r 300` + `tesseract -l por --psm 6`) roda antes do fallback de visão (~0,5s).
  - `parseBrazilianPdfStatement` suporta timestamps (`10/11/2026 - 05:15:37`), linhas `SALDO DIA 0,00 C 6,82 C` (pegando o último valor da linha) e ordenação mais-recente-primeiro via `updateBalance`.
  - `parseRawPdfRows` valida cada linha individualmente e descarta `SALDO DIA` / linhas inválidas sem perder as demais movimentações.
- **Conciliação entre contas para previstos (`import/index.ts`, `import/routes.ts`, `ImportPage.tsx`):**
  - `DEBITO PRESTACAO HAB` debitado na Caixa agora encontra e concilia `Apartamento Miami: Juros de obra` mesmo quando o financiamento está previsto em outra conta (ex.: Nubank), preferindo sempre a mesma conta (`+500` de penalidade para outra conta), com tolerância de ±60% para dívidas e confirmação que move e efetiva o lançamento na conta importada (e dá baixa na parcela da dívida).

### Descrições completas (Nubank PDF / CSV), criação de categorias pela IA e conciliação conservadora (29/12/2026)

- **Nubank Conta PDF e CSV multicoluna (`pdf.ts`, `import/index.ts`, `app.css`):**
  - `parseBrazilianPdfStatement` normaliza acentos (`normalizeText`) antes de `IGNORE_RE`/`BALANCE_LINE_RE` (evitando que `"Total de saídas"` / `"Total de entradas"` fossem importados como lançamentos) e adiciona `parseSectionGroupedPdf` para agrupar linhas de 1 ou 2 linhas (ex.: `"Transferência enviada pelo Pix - FULANO - CAIXA"`).
  - `parseCSVStatement` agora combina colunas de histórico/tipo + descrição/favorecido (ex.: Banco Inter `"Pix enviado - MARIA SILVA"`).
  - CSS `.import-line__check` atualizado com `min-width: 0` e `overflow-wrap: anywhere` para exibir nomes completos sem cortes no celular e desktop.
- **Sugestão e criação de novas categorias em `/importar` (`shared/schemas/ai.ts`, `ai/schemas.ts`, `ollama.ts`, `ImportPage.tsx`):**
  - `aiImportSuggestionSchema` e `suggestImportLines` agora aceitam `suggestedNewCategory` apenas quando nenhuma categoria existente se encaixa bem (recolhendo para categoria existente se já existir por nome normalizado).
  - Na prévia, aparece o botão 1-clique **`Criar categoria “…”`** (aplicando automaticamente a itens com a mesma sugestão) e a opção **`+ Criar nova categoria…`** dentro do `<select>` com input inline (nada é criado sem confirmação do usuário).
- **Conciliação conservadora (`packages/core/src/import/index.ts`):**
  - Remove ruído bancário (`NOISE_TOKENS`) e exige correspondência real de descrição (`hasStrongDescriptionMatch`) para conciliar previstos em outra conta ou com valor aproximado; na mesma conta sem descrição compatível, nunca casa valor estimado/aproximado e só casa valor exato em ±2 dias do vencimento.
- **Refino de transferências próprias, portabilidade de salário, boletos truncados e subcategorias (`packages/core/src/import/*`, `apps/api/src/ai/*`, `apps/api/src/jobs/ai-import.ts`, `apps/api/src/modules/import/routes.ts`, `apps/web/src/pages/import/ImportPage.tsx`):**
  - `classifyStatementLine` extrai fragmentos de CPF (`extractCpfFragments`, ignorando CNPJs) e nunca marca `own_transfer` quando há CPF conflitante ou apenas 1 token de nome (`matchSelfName` exige ≥2 palavras distintas quando há múltiplas cadastradas, ou CPF/dica de conta).
  - Entradas de mesmo titular vindas de banco não cadastrado (ex.: conta-salário via portabilidade) sinalizam `portabilidade de salário`, não forçam `treatAsTransfer` na UI e entram na sugestão por histórico/IA; `reconcileStatement` usa janela dedicada `salaryPortabilityMatch` (`days <= 4`) para conciliar salário/adiantamento sem que um 13º no fim do mês case com o salário do mês seguinte, e amplia valor exato sem descrição na mesma conta para ±4 dias (shift de fim de semana/feriado).
  - `hasStrongDescriptionMatch` reconhece correspondência por prefixo em tokens ≥4 chars (ex.: boleto truncado `INOV` ↔ `Inovar`) e sinônimos de seguro/proteção patrimonial.
  - IA e `/importar` passam a suportar categorias e subcategorias hierárquicas (`Categoria › Subcategoria`, `suggestedParentCategory`, `<select>` agrupado com `↳ Subcategoria`, criação inline de subcategoria e botão 1-clique `Criar subcategoria “Pai › Nome”`).
- **Reembolso no mesmo extrato, ajuste de início de caixinha e `SelectMenu` (`packages/shared/src/schemas/import.ts`, `apps/api/src/modules/import/routes.ts`, `apps/web/src/components/SelectMenu.tsx`, `apps/web/src/pages/import/ImportPage.tsx`, `apps/web/src/pages/accounts/AccountFormPage.tsx`, `apps/web/src/styles/app.css`):**
  - `POST /import/commit` aceita `reimbursesImportKey` para vincular reembolsos a despesas importadas no mesmo extrato (inserção em duas passagens).
  - `extendCounterpartStart` permite recuar `initialDate` de caixinhas/contas de destino criadas depois da transferência (idempotente na reimportação; caixinhas vazias mantêm `initialBalance = 0` e contas já usadas preservam saldo atual), e o formulário de nova caixinha herda a data inicial da conta-mãe.
  - Novo componente `SelectMenu` (popover no desktop, bottom sheet no celular, busca, grupos, subcategorias recuadas e selos) em `/importar` e contas, somado ao estilo uniforme global de `<select>` nativos.
- **Transferência própria sem banco no extrato & proteção em PDF de fatura (`packages/core/src/import/*`, `apps/api/src/modules/import/routes.ts`, `apps/web/src/pages/import/ImportPage.tsx`):**
  - `classifyStatementLine` separa entradas de banco externo identificado (ex.: Sicoob → portabilidade de salário) de Pix do mesmo titular sem banco informado (Caixa/PagBank/Mercado Pago → mantém `treatAsTransfer = true` e não sugere receita aleatória via IA).
  - `POST /import/preview` procura contrapartida exata (±3 dias) nas outras contas do espaço quando há exatamente 1 conta candidata, preenchendo `targetAccountId` automaticamente.
  - `isInvoicePaymentLine` (fatura) reconhece `"Pagamento de/da fatura"` independentemente do sinal em PDFs invertidos, e `findShiftedInstallmentPlan` tolera pequenas diferenças de arredondamento (`max(10, 2%)`).
- **Remoção de prefixos bancários & score proporcional de fatura (`packages/core/src/import/*`, `apps/api/src/modules/import/routes.ts`, `apps/web/src/pages/import/ImportPage.tsx`):**
  - `stripStatementBoilerplate`, `isGenericRulePattern` e `trigramSimilarity` limpam prefixos/sufixos bancários em `suggestRulePattern`, `matchCategoryRule`, `tokenizeForMatch` e no histórico de `POST /import/preview`; criação de regras genéricas é bloqueada na API e omitida na UI.
  - `matchInvoiceCandidate` passa a pontuar por distância relativa ao valor restante da fatura e `POST /import/preview` usa o cartão da conta de origem como dica para `"Pagamento de fatura"`.
- **Ações em lote para Terceiros/Reembolso e clareza em `/em-dia` (`packages/shared/src/schemas/transactions.ts`, `apps/api/src/modules/transactions/routes.ts`, `apps/api/src/modules/catchup/routes.ts`, `apps/web/src/pages/transactions/TransactionsPage.tsx`, `apps/web/src/pages/catchup/CatchUpPage.tsx`):**
  - `POST /transactions/batch` adiciona `mark_third_party` e `mark_reimbursement`, expostos na barra de seleção de `/lancamentos` junto ao `SelectMenu` agrupado de categorias.
  - `GET /catch-up` omite caixinhas recém-criadas vazias; `GET /catch-up/summary-ai` inclui faturas de cartão em aberto no diagnóstico e fallback; `/em-dia` exibe motivo exato das pendências restantes e botão **`Já está paga (só baixar)`** para dar baixa sem alterar o saldo da conta.
