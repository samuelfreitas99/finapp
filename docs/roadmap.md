# Roadmap e progresso

**Para qualquer IA**: pegue a primeira tarefa não marcada da fase atual, leia os docs indicados, implemente com testes, marque `[x]` aqui no mesmo PR e anote em "Registro" o que foi feito. Fase atual: **Fase 15** (Fases 11–14 concluídas! Plano completo das Fases 11–16 em `docs/plano-fase-11.md`: leia antes de começar; cada item abaixo aponta a seção do plano).

Legenda dos docs: RN = regras-de-negocio.md, MD = modelo-de-dados.md, ARQ = arquitetura.md, API = api.md, DS = design.md.

## Fase 0: Fundação
- [x] Decisões e documentação inicial
- [x] Criar repositório privado `finapp` e subir esta documentação
- [x] Monorepo pnpm (core, shared, api, web), TypeScript strict, ESLint, Prettier, Vitest (ARQ)
- [x] `infra/docker-compose.dev.yml` (Postgres) e `docker-compose.yml` de produção, `.env.example` (ARQ)
- [x] CI no GitHub Actions: lint, typecheck, test, build
- [x] Protótipos das telas principais como Artifact para aprovação (DS): https://claude.ai/artifact/TipKvxg72ojK7zERMLsgzH (aprovado em 01/10/2026)
- [x] Subdomínio no túnel Cloudflare existente apontando para o app "hello world" (ARQ › Deploy)
- [x] Backup diário com restic + teste de restauração (ARQ › Backup)
  - [x] destino externo (offsite): Google Drive do `contato.finappoficial@gmail.com` via rclone (03/10/2026)

## Fase 1: Núcleo (`packages/core`, só funções puras e testes)
- [x] `money`: centavos, divisão com resto (5.1), formatação pt-BR (RN 5.1)
- [x] `dates`: clampDay, addMonths, Páscoa, feriados nacionais, dia útil, nthBusinessDay, lastBusinessDay, adjust (RN 2)
- [x] `recurrence`: gerar ocorrências, salário em partes (RN 3)
- [x] `cards`: datas da fatura, invoiceForPurchase, melhor dia de compra, status, limite disponível (RN 4)
- [x] `installments`: gerar parcelas, plano em andamento, antecipação com desconto (RN 5)
- [x] `debts`: fixed, price, sac, variable, balloon, painel, amortização, quitação, fases e completion_date (RN 6)
- [x] `projection`: fluxo de caixa mensal (RN 7)
- [x] `splits`: divisão, saldos, simplificação de dívidas (RN 10, 11)

## Fase 2: Base usável
- [x] Schema Drizzle de identidade, espaços, contas, categorias, tags, contatos, feriados, lançamentos (MD)
- [x] Better Auth com convite; espaço pessoal criado no cadastro (ARQ › Autenticação)
- [x] Seed: categorias padrão brasileiras e feriados
- [x] API: contas, categorias, lançamentos, transferências, ajuste, Pix (API)
- [x] Web: layout, navegação, tema, login/cadastro, telas de contas e lançamentos, botão + (DS)
- [x] Dashboard simples (saldo atual, previsto, receitas x despesas)
- [x] PWA instalável (manifest, service worker, ícones)
- [ ] Deploy no servidor e uso real

## Fase 3: Cartões e parcelamentos
- [x] Schema: cartões, faturas, pagamentos, planos de parcelamento
- [x] API e telas de cartões e faturas, pagar fatura (total/parcial), estorno
- [x] Compra parcelada com prévia, parcelamentos ativos, antecipar, cancelar
- [x] Parcelamento fora do cartão (carnê/boleto)
- [x] Limite disponível e melhor dia de compra na UI

## Fase 4: Recorrências e projeção
- [x] Schema e API de recorrências (com prévia e "alterar a partir de")
- [x] Salário em partes e receitas avulsas a receber
- [x] Despesas fixas (conta e cartão), confirmar com valor real
- [x] Job pg-boss de geração
- [x] Tela de Planejamento: projeção 12 meses

## Fase 5: Dívidas e empréstimos
- [x] Schema de dívidas, fases, parcelas, eventos, índices
- [x] Cadastro com prévia (todos os tipos e sistemas), painel e cronograma
- [x] Pagar, pagar adiantado, amortizar, quitar
- [x] Cartão de terceiro, empréstimo no cartão, emprestei/peguei com pessoa
- [x] Imóvel na planta com fases e data de entrega

## Fase 6: Alertas
- [x] Web Push (VAPID), inscrição e configurações
- [x] Job diário de alertas e central de notificações
- [x] Cadastro de dívida mais guiado: "Começando agora" ou "Já estou pagando" (quantas faltam, próximo vencimento, valor da parcela; taxa opcional), campos avançados recolhidos
- [x] Imóvel com entrega incerta: prazo do contrato + previsão de entrega, aviso de estimativa, ação "Recebi as chaves" (pior caso no Planejamento fica para depois)
- [x] Salário variável (horas extras, feriados): "valor muda todo mês" também em receitas, inclusive salário em partes
- [x] Lembretes e checklist com notificação no horário
- [x] Lançamentos offline com fila

## Fase 7: Planejamento e relatórios
- [x] Orçamentos por categoria com alertas
- [x] Metas
- [x] Relatórios (categoria, mensal, patrimônio, dívidas)
- [x] Anexos de comprovantes
- [x] Importação OFX/CSV com deduplicação e regras de categoria
- [x] Exportação CSV/XLSX/JSON
- [x] Passkeys, 2FA, bloqueio por PIN, audit log

## Fase 8: Compartilhamento e racha
- [x] Espaço compartilhado: convites, membros, seletor de espaço, visão consolidada
- [x] Divisão de despesas do casal e saldo entre membros
- [x] Racha: grupos, despesas, saldos, simplificação, acertos com Pix
- [x] Integração do racha com o espaço pessoal

## Fase 9: Extras
- [x] Correção por índice (INCC/IPCA/IGP-M) com busca automática (API pública do Banco Central/IBGE, gratuita)
- [x] Simuladores: "e se eu comprar em Nx?" e quitação antecipada
- [x] Resumo semanal/mensal por push
- [x] Empacotar como app Android (Capacitor/TWA), se fizer falta — decidido **não empacotar** por ora (ADR-019); guia de instalação do PWA em `docs/instalar-no-celular.md`

## Fase 10: Polimento pós-lançamento (proposta, ver `avaliacao-e-futuro.md`)
- [x] Dívidas: pagar adiantado informando o **valor cobrado** (desconto em valor, não só taxa)
- [x] Dívidas: "Adiantar parcelas" (quantidade, das próximas ou das últimas)
- [x] Dívidas: ações no topo do painel (Pagar próxima, Adiantar, Amortizar, Quitar, Simular), editar dados, selo de atraso na lista
- [x] Dívidas: cadastro de imóvel guiado ("O que o seu contrato tem?") e parcelas já vencidas marcadas como pagas
- [x] Índices: IPEADATA como reserva do Banco Central para INCC-M e IGP-M
- [x] Menu "Mais" agrupado por seção
- [x] Primeiros passos no Início (checklist que some quando concluído)
- [x] Espaços: transferir posse e excluir espaço; textos dos dois tipos de convite
- [x] Troca de domínio: script do túnel com hostname por parâmetro e roteiro de migração
- Antes de abrir ao público:
  - [x] Esqueci a senha (link por e-mail via SMTP, ou gerado pelo servidor com `--reset-link`)
  - [x] Conta de e-mail para envio (SMTP) configurada no `.env` (Gmail `contato.finappoficial@gmail.com` com senha de app)
  - [x] Política de privacidade e termos de uso (LGPD): `/privacidade` e `/termos`, públicas; texto simples, **sem revisão jurídica** (recomendada antes de abrir a estranhos)
  - [x] Backup externo (offsite): Google Drive, cópia diária após o backup local, restauração testada
  - [ ] Cadastro aberto com Cloudflare Turnstile (só quando sair do convite)

## Fase 11: Confiabilidade dos números (ver `plano-fase-11.md`)
- [x] 11.1 Itens de cartão efetivados na data (job) e fora dos "vencidos" (ADR-020)
- [x] 11.10 Teste de consistência Início x Planejamento x Relatórios x Orçamentos
- [x] 11.2 Previsto e "a pagar no mês" do Início com a mesma fonte do Planejamento (ADR-021)
- [x] 11.3 Vencidos explícitos na projeção
- [x] 11.4 Transferências com contas fora dos totais na projeção
- [x] 11.5 Pagamento de fatura no extrato de conta vira categoria técnica
- [x] 11.6 Fatura que importa (core) e tela de Cartões sem risco de pagar a errada
- [x] 11.7 Aviso de cartão sem conta de pagamento
- [x] 11.8 Navegação inteligente (dívida, parcelamento, fatura, categoria, mês)
- [x] 11.9 Editar parcelamento e cadastro ancorado na fatura (ADR-022)

## Fase 12: Importação inteligente e "Colocar em dia"
- [x] 12.1 Classificador de linhas do extrato (core) + código do banco nas contas + "como você aparece nos extratos"
- [x] 12.2 Transferências entre minhas contas (par automático, "Converter em transferência")
- [x] 12.3 Pagamento de fatura ligado à fatura certa ("Converter em pagamento de fatura")
- [x] 12.4 Parcelamentos criados/ligados/corrigidos na importação da fatura
- [x] 12.5 Saldo do banco x app com explicação da diferença
- [x] 12.6 Assistente "Colocar em dia" (`/em-dia`)
- [x] 12.7 Categorização por histórico (`pg_trgm`)
- [x] 12.8 Lembrete opcional de importar

## Fase 13: Contas de passagem, caixinhas e transferências programadas
- [x] 13.1 Caixinhas dentro das contas (ADR-023)
- [x] 13.2 Transferência recorrente
- [x] 13.3 Cobertura de débitos (aviso + transferir com um toque)

## Fase 14: Organização e telas
- [x] 14.1 Início revisado ("Precisa da sua atenção", gastos por categoria, menor saldo previsto)
- [x] 14.2 Tela "Compromissos" por mês e Parcelamentos com filtros
- [x] 14.3 Planejamento: itens do mês, gasto médio do cartão, pior caso do imóvel
- [x] 14.4 Lançamentos: filtro de atrasados e seleção múltipla

## Fase 15: IA local (opcional, ADR-024, detalhe em `docs/fase-15-ia.md`)
- [x] 15.1 Ollama no compose (perfil `ai`, CPU/RAM limitados, rede interna) + benchmarks reais (`qwen3.5:4b` com `think: false`)
- [x] 15.2 Camada de provedor de IA desacoplada (`none` / `ollama`) + `GET /api/ai/status`
- [x] 15.3 Inteligência financeira estrutural (reembolso líquido, terceiros em trânsito, empréstimos)
- [x] 15.4 Categorização e classificação assistida na importação e atualização retroativa
- [x] 15.5 Reconhecimento de recorrências variáveis, análise comportamental e simulações
- [x] 15.6 Lançamento por linguagem natural (parser determinístico + IA reserva)
- [x] 15.7 Assistente financeiro conversacional com ferramentas controladas
- [x] 15.8 Extrato em PDF (extrator determinístico + IA reserva)
- [x] 15.9 Testes completos, documentação final, deploy e ativação da IA

## Fase 16: Limpeza dos dados reais (Samuel, pelo app; checklist em `plano-fase-11.md`)
- [ ] Dados de produção conferidos e em dia

## Fase 17: Polimento de UX, Fluxo "Colocar em dia" e Movimentações Especiais na UI (`docs/plano-fase-17-18.md`)
- [x] 17.1 Fatura antiga (12 meses + livre) em `/importar` + retorno guiado `?retorno=/em-dia` + botão "Ver fatura" e resumo do que falta
- [x] 17.2 Movimentações especiais na UI (reembolso vinculado, terceiro, empréstimo na importação), pré-preenchimento de fixas e revisão de CSS/espaçamentos

## Fase 18: IA Pessoal: Memória Individual, Chat Persistente, Visão, Push e Orçamentos (`docs/plano-fase-17-18.md`)
- [x] 18.1 Memória e aprendizado individual da IA por `(space_id, user_id)` (migração `0033`)
- [x] 18.2 Chat persistente + aba Memória em `/assistente` + atalhos na Home + orientação IA em `/em-dia`
- [x] 18.3 Leitura de comprovantes Pix e cupons por imagem (`qwen3.5:4b` visão local)
- [x] 18.4 Sugestão inteligente de orçamentos + resumo push enriquecido com IA
- [x] 18.5 Testes completos, documentação final, push e deploy em produção

## Dúvidas em aberto
- Imóvel com entrega incerta: a projeção usa a **previsão** de entrega; o "pior caso" (prazo do contrato) ainda não tem visão própria no Planejamento.
- Recorrências: a geração começa no **mês atual** (ou no início da regra, se for depois); meses passados não são criados. Usa só os feriados nacionais (os locais do espaço ainda não entram). No cartão, ocorrências com data até hoje viram itens efetivados na fatura; na conta, ficam previstas até confirmar. Ocorrência excluída pelo usuário não volta (`recurrence_key` único).
- Fatura com pagamento parcial: o restante só vira "Saldo anterior" da fatura do mês seguinte **depois do vencimento** (antes disso ainda dá para completar o pagamento nela). Fatura vencida sem nenhum pagamento (`overdue`) continua cobrando o total nela mesma. O saldo anterior é calculado (`invoiceLedger` no core), não é um lançamento.
- Override de fechamento numa fatura reposiciona só compras avulsas de faturas vizinhas ainda sem pagamento; parcelas ficam na fatura do plano. Mudar o dia de fechamento/vencimento do cartão recalcula as datas das faturas abertas sem override, mas não move itens já lançados.
- Cartão adicional (`parent_card_id`) existe no banco, mas ainda não é usado pela API (limite compartilhado e fatura do titular ficam para depois).
- Nome definitivo do app (provisório: FinApp)
- Carnaval (seg/ter) e Corpus Christi contam como **não úteis por padrão** (`nationalHolidays` com `carnival`/`corpusChristi` = `true`), seguindo o calendário bancário: vencimentos adiam e o 5º dia útil do salário fica na data mais tardia (conservador). Configurável por espaço quando houver tela de configurações.
- Recorrência com `parts` (salário dividido): `start_date`/`end_date` delimitam o **mês de referência**, então o salário do último mês ainda é gerado no mês seguinte; sem `parts`, nada é gerado depois de `end_date`. Partes percentuais usam `floor` e a última recebe o resto; partes com valor fixo precisam somar o total. Recorrência semanal usa o dia da semana de `start_date` e não aceita `parts`.
- Status da fatura depois do fechamento: `paid` se pagamentos ≥ total; `partial` se houve algum pagamento menor (mesmo após o vencimento, porque o restante vira "Saldo anterior" na próxima); `overdue` só quando venceu **sem nenhum** pagamento; senão `closed`.
- Antecipação com taxa mensal: desconto por valor presente arredondado **para baixo** (não promete economia maior que a real). Só parcelas em faturas depois da aberta podem ser antecipadas.
- Plano cadastrado em andamento ("parcela 4 de 10"): a parcela 4 vai na fatura em que cai a data de hoje; o painel (`planSummary`) considera só as parcelas existentes.
- Dívidas: SAC divide a amortização com a regra de 5.1 (resto na 1ª); Price com taxa 0 usa parcela arredondada para cima e a última ajusta. Fase `variable`: antes do primeiro valor informado, usa esse primeiro valor como estimativa. Fases que começam após a entrega usam o mês seguinte ao de `completion_date`, no dia do vencimento cadastrado. Quitação = principal ainda não amortizado das parcelas não pagas (sem juros futuros). Correção por índice é aplicada pelo chamador às parcelas pendentes do mês (aniversário/mensal).
- Projeção: despesas previstas já vencidas entram no 1º mês (ainda vão sair da conta); receitas previstas vencidas e não confirmadas ficam de fora (conservador).
- Divisão (casal e racha): nos modos proporcionais cada parte é arredondada para baixo e o resto inteiro vai para quem pagou (se não participa, para o 1º participante). Simplificação gulosa com desempate por id.
- Orçamentos: `consumido` conta só despesas **efetivadas** (previstas não entram), por competência (cartão pela fatura, estorno no cartão abate), e a categoria principal inclui as subcategorias; o orçamento é sempre da categoria principal. Orçamento de um mês específico sobrepõe o geral. A sobra acumulada olha até 12 meses para trás e só a partir do mês em que o orçamento geral foi criado; estouro zera a sobra (não vira dívida). Visão por data da compra no cartão (RN 1) ainda não existe.
- Metas (cofrinho, ADR-017): o guardado é a soma dos aportes e retiradas de cada meta (com histórico e desfazer); a conta vinculada é só informativa e o app avisa se o reservado passar do saldo dela. `aporte_sugerido = ceil((alvo - guardado) / meses)`, contando o mês corrente (mínimo 1); prazo vencido sugere o que falta de uma vez; sem prazo não há sugestão. Metas não geram alerta por enquanto.
- Relatórios: só lançamentos **efetivados**, sem categorias técnicas; despesa por competência (cartão pela fatura, estorno abate), receita pela data; subcategoria soma na categoria principal; as 9 maiores aparecem e o resto vira "Outras". Patrimônio líquido = contas positivas + a receber de pessoas + imóveis já entregues − faturas em aberto − contas negativas − principal das dívidas ativas (sem juros futuros); não há histórico mês a mês do patrimônio ainda. O relatório de dívidas usa `GET /debts` (sem endpoint próprio).

- Anexos: o arquivo fica no Postgres (ADR-016), no máximo 8 MB e 10 por lançamento; aceita JPG, PNG, WebP e PDF. Comprovante só no lançamento aberto para edição (não em transferências); exclusão é lógica (os bytes ficam no banco). Não há anexo em dívida, fatura ou meta, nem envio offline na fila.

- Importação: só extrato de **conta** (fatura de cartão em CSV ainda não). Cada item vira receita/despesa **efetivada** na conta escolhida, com chave `import_key` única por conta (FITID do OFX, ou data+valor+descrição com contador); a chave vale mesmo para lançamentos excluídos depois, então o que foi apagado não volta. Itens com valor igual a até 2 dias de um lançamento existente aparecem como "parece repetido" e vêm desmarcados. Itens anteriores ao saldo inicial da conta são ignorados. Regras de categoria casam por trecho da descrição (sem acento e caixa; vence o trecho mais longo) e são por tipo (despesa ou receita); a regra sugerida usa as 3 primeiras palavras sem números. CSV: colunas reconhecidas pelo nome (data, descrição, valor ou débito/crédito); "Inverter sinais" para bancos que mostram saída como positiva. Não há conciliação com lançamentos previstos.
- Exportação: espaço ativo inteiro, sem filtro de período; CSV (`;`, BOM, valores com sinal e vírgula, células que parecem fórmula recebem apóstrofo), XLSX (abas Lançamentos e Contas) e JSON completo em centavos. Não inclui anexos nem dados de usuários.
- Audit log: uma linha por requisição de escrita bem-sucedida no espaço (hook em `spaceScoped`), com usuário, entidade, id, ação (`create`/`update`/`delete` ou o verbo da rota) e o corpo enviado sem campos sensíveis (`after`); `before` não é preenchido (só o que foi enviado). Importação e anexos registram só a ação (sem conteúdo). Qualquer membro do espaço vê o histórico.
- Bloqueio por PIN: 4 a 6 números, guardado com hash scrypt em `user_settings.lock_pin_hash`; o app pede ao abrir e após 60 s em segundo plano, e a verificação trava por 1 minuto depois de 5 erros (contagem em memória, zera ao reiniciar a API). É uma **trava de tela**: não criptografa nada nem invalida a sessão; quem tem o cookie de sessão continua acessando a API. Esqueceu o PIN: sair e entrar com a senha, depois desligar/trocar.
- 2FA: TOTP (aplicativo autenticador) pelo plugin `two-factor` do Better Auth, com 10 códigos de backup de uso único mostrados uma vez; segredo e códigos ficam cifrados em `two_factors`. Ligar e desligar exigem a senha; o login com 2FA ligado devolve `twoFactorRedirect` e só cria a sessão depois do código (5 tentativas por minuto por IP e trava do plugin por conta). Não há "confiar neste aparelho" nem 2FA por e-mail/SMS (e-mail ainda não é enviado pelo app). Se perder o aplicativo e os códigos de backup, só recuperando pelo banco (um administrador remove a linha de `two_factors` e zera `users.two_factor_enabled`).
- Passkeys: plugin `@better-auth/passkey` (WebAuthn); o `rpID` é o domínio de `APP_URL` (hoje `financas.voleidraft.top`): **trocar de domínio invalida as chaves** (a senha continua valendo). Entrar com passkey vale como segundo fator e **não pede o código do 2FA**. O cerimonial completo (criar/usar a chave no aparelho) só foi testado até a geração das opções e o mapeamento do banco: a validação criptográfica depende do autenticador do aparelho e precisa de um teste manual no celular depois do deploy. Não há exigência de HTTPS no dev além de `localhost`.
- Espaço compartilhado: o dono cria o espaço, convida (código de 7 dias, uso único, e-mail opcional) e remove membros; membros veem e editam tudo e podem sair; o dono não sai. Espaço pessoal nunca é compartilhado (convite para ele é recusado). Quem já tem conta entra por `POST /api/invites/accept`; quem não tem, usa o código no cadastro. Desde a Fase 10: o dono **passa a posse** a um membro (vira membro e pode sair) e **exclui** o espaço digitando o nome; exclusão lógica (`spaces.deleted_at`): some para todos, os dados ficam no banco, convites não usados são apagados e o ativo de quem estava nele volta para o pessoal. Excluir a conta apaga de vez um espaço compartilhado já excluído do qual era dono. A ligação do racha só lança num espaço enquanto a pessoa é membro dele (sair ou excluir para os lançamentos novos). Contas e cartões do espaço compartilhado têm `owner_user_id` no banco, mas a API ainda não usa. O consolidado soma saldo, previsto e receitas/despesas efetivadas de todos os espaços do usuário (cada um por seu `buildDashboard`); a divisão de despesas entre membros é o próximo item.
- Divisão no casal: por despesa, na tela de edição ("Dividir com o espaço"): quem pagou com dinheiro próprio + `equal`/`percent`/`amount`; o resto da divisão vai para quem pagou; despesa sem divisão não gera saldo (saiu do dinheiro do espaço). O saldo só conta despesas **efetivadas** e não excluídas; se o valor mudar depois, a tela avisa ("refazer a divisão") e o saldo usa as partes gravadas. O padrão do espaço (igual, percentual ou sem divisão) é só **sugestão** na tela de divisão: não divide sozinho as despesas novas. Acerto = pagamento registrado entre dois membros (desfazível). Despesas de cartão podem ser divididas como as demais.
- Racha: grupo fora de qualquer espaço; acesso por participante (`split_participants.user_id`). Amigo sem conta entra só com o nome e pode ser "assumido" depois por quem entrar com o código (`join_code`, o mesmo formato dos convites). Despesa com um ou mais pagadores e divisão `equal`/`percent`/`amount`/`shares`; o resto dos centavos vai para o primeiro pagador. Quem aparece em despesa ou acerto não pode ser removido; grupo arquivado fica só para consulta. "Acertos com Pix" registra o pagamento (método livre); não gera cobrança nem lançamento (isso é a integração com o espaço pessoal, próximo item). Nesta versão a tela cadastra um pagador por despesa (a API aceita vários). Qualquer participante com conta edita e exclui despesas do grupo.
- Integração do racha: opcional por grupo e por pessoa. A **parte** do usuário em cada despesa vira uma despesa efetivada (data da despesa, categoria escolhida ou sem) na conta que ele escolher, em qualquer espaço dele; sincroniza ao ligar (inclui o passado) e a cada despesa lançada, editada ou excluída no grupo, e sob demanda. Escolha de modelo: o lançamento é o **custo** da pessoa, então o saldo da conta já embute o que ela deve ou tem a receber (quem pagou tudo vê só a própria parte; quem não pagou vê a parte debitada mesmo antes de acertar). Por isso **acertos entre amigos não geram lançamento** (só movem dinheiro entre "a receber" e caixa, sem mudar o custo) e não há linha "a receber" separada no Planejamento. O que o usuário apagar do lançamento não é recriado; desligar mantém o que já foi criado. Despesa com data anterior ao saldo inicial da conta é ignorada.
- Índices automáticos: job às 09:30 e 15:30 (e na subida) busca os últimos 6 meses: IPCA no IBGE/SIDRA (agregado 1737, variável 63) com reserva no Banco Central (SGS 433); INCC-M no SGS 192 e IGP-M no SGS 189. Valor digitado à mão (`source = manual`) nunca é sobrescrito; valor automático é atualizado se a fonte revisar. A **aplicação** da correção continua sendo uma ação do usuário na dívida ("Aplicar correção"), agora com o valor do mês já preenchido. Falha de rede só vai para o log e aparece no botão "Buscar índices". O formato do Banco Central foi implementado pela documentação do SGS e testado com amostras; a primeira busca real em produção precisa ser conferida no log (`índices atualizados`). Em 03/10/2026 o host `api.bcb.gov.br` não resolvia no DNS (NXDOMAIN); por isso o **IPEADATA** (Ipea, OData, gratuito, sem chave) virou a reserva de todos os índices: INCC-M `IGP12_INCCMG12`, IGP-M `IGP12_IGPMG12`, IPCA `PRECOS12_IPCAG12`. A API dele ignora `$top`/`$filter` e devolve a série inteira; o app guarda só os últimos 7 meses (a mesma janela do SGS). Ordem: IPCA = IBGE → BCB → Ipea; INCC e IGP-M = BCB → Ipea.
- Simuladores (só simulam, nada é gravado): **compra parcelada** (sem juros, com juros ao mês pelo Price, ou pela parcela informada, com a taxa embutida calculada), impacto no saldo previsto do Planejamento (parcelas na fatura do cartão escolhido ou uma por mês a partir do próximo; aponta o primeiro mês que fica negativo por causa da compra) e comparação à vista x parcelado a valor presente com o rendimento do dinheiro (padrão 0,8% ao mês, editável); **quitação antecipada** (`POST /debts/:id/simulate`): quanto custa quitar hoje e, com um valor extra em dívida Price/SAC, as duas opções (menos parcelas ou parcela menor) com juros economizados. O resultado bate com a amortização real (testado). O simulador de compra não usa o limite do cartão.
- Resumos por push: tipos `weekly_summary` (toda segunda, 08:00: semana de segunda a domingo que passou, comparada à anterior, com maior categoria e o que vence nos próximos 7 dias) e `monthly_summary` (todo dia 1º: mês anterior inteiro). Começam **desligados** (`OFF_BY_DEFAULT_NOTIFICATIONS`); o usuário liga em Configurações. Cada resumo soma **todos os espaços** do usuário, por data efetivada e sem categorias técnicas (como o Início, não por competência de fatura), e sai uma vez por período (chave por usuário). Respeita o horário de silêncio como os demais avisos. Roda no job diário das 08:00.

## Registro
- 01/10/2026: decisões e documentação inicial (Claude).
- 01/10/2026: monorepo pnpm (core, shared, api com `/api/health`, web mínima), TS strict, ESLint, Prettier, Vitest, Dockerfile, compose de dev e produção, `.env.example`, CI. Servidor preparado: projeto em `/srv/finapp`, Node 22 via fnm, pnpm via corepack (Claude no servidor). Portas ajustadas por conflito com outros projetos (ver ADR-012).
- 01/10/2026: produção no ar em https://financas.voleidraft.top (finapp-prod: `finapp-api` em 127.0.0.1:3010, `finapp-db`), rota adicionada ao túnel com `infra/cloudflared/add-financas-hostname.sh` (DNS criado pelo script; o servidor tem `/root/.cloudflared/cert.pem`). Apps financeiros antigos removidos do servidor (Claude).
- 01/10/2026: backup diário (`finapp-backup`: pg_dump -Fc → restic local em `/srv/finapp-backups/restic`, 03:00, retenção 7/4/12) e `infra/backup/restore.sh`; primeiro backup e teste de restauração OK. Falta destino externo (Claude).
- 01/10/2026: protótipos aprovados; `packages/core`: `money` (centavos, `splitCents`, `formatBRL`, `parseBRL`), `dates` (ISO, `clampDay`, `addMonths` com dia âncora, dias úteis) e `holidays` (Páscoa, feriados nacionais) com testes (Claude).
- 01/10/2026: `packages/core/recurrence`: `resolveDayRule`, `splitParts`, `generateOccurrences` (mensal, a cada N meses, anual, semanal, salário em partes com `monthOffset`) e `splitRecurrenceFrom` ("alterar a partir de"), com os exemplos da RN 3 (Claude).
- 01/10/2026: `packages/core/cards` (datas da fatura com overrides, `invoiceForPurchase`, período, melhor dia de compra, status, saldo anterior, limite disponível) e `installments` (parcelas no cartão e fora, plano em andamento, cancelamento, antecipação com desconto, painel), com os exemplos da RN 4 e 5 (Claude).
- 01/10/2026: `packages/core/debts`: cronogramas fixed, price, sac, variable (estimativa), balloon; correção por índice; amortização extraordinária (reduzir prazo/parcela); desconto por antecipação; quitação; painel; fases do imóvel com data de entrega (Claude).
- 01/10/2026: `packages/core/projection` (fluxo de caixa mês a mês, comprometido/livre, meses negativos) e `splits` (divisão equal/percent/amount/shares, saldos, acertos, simplificação). **Fase 1 concluída** (Claude).
- 01/10/2026: schema Drizzle + migração `0000_init` (tabelas do Better Auth `users`/`sessions`/`auth_accounts`/`verifications`, espaços, membros, convites, configurações, contas, categorias, tags, contatos, feriados, lançamentos, tags de lançamento), enums em `packages/shared`, `pnpm db:generate`/`db:migrate`, teste de integração em banco temporário (CI com serviço Postgres) (Claude).
- 01/10/2026: Better Auth (e-mail/senha, sessão em cookie) em `/api/auth/*`, cadastro só com convite (reserva atômica, convite por e-mail e para espaço compartilhado), espaço pessoal + configurações no cadastro, `GET /api/me`, `GET/POST /api/invites`, convite de administrador por CLI, migrações automáticas na subida da API; testes de integração do fluxo (Claude).
- 01/10/2026: correções da revisão do Codex no core (PR #11). Seed idempotente (`apps/api/src/db/seed.ts`): feriados nacionais (`space_id` nulo) do ano anterior até +30 anos, 23 categorias padrão + 4 técnicas (`invoice_payment`, `adjustment`, `transfer`, `loan`) criadas no cadastro do espaço pessoal; roda na subida da API (`RUN_SEED=false` desliga) e em `pnpm db:seed` (Claude).
- 01/10/2026: API de contas (CRUD, saldo atual/previsto, arquivar), categorias (CRUD, subcategoria de um nível, técnicas protegidas), lançamentos (lista com filtros e cursor, receita/despesa, Pix, efetivar, editar, excluir lógico), transferências e ajuste de saldo; acesso por espaço em `modules/spaces/scope.ts`; `packages/core/balances` (`signedAmount`, `accountBalance`, `adjustmentAmount`) e `todayIn`; migração `0002` (ajuste com sinal, ADR-013) (Claude).
- 01/10/2026: web, parte 1 (casca): tokens claro/escuro, tema, login e cadastro com convite, layout com barra inferior e "+" (mobile) e barra lateral (desktop), ocultar valores, tela "Mais"; telas de contas e lançamentos ainda são provisórias (ADR-014) (Claude).
- 02/10/2026: web, parte 2: tela de contas (lista com saldo atual e previsto, total, criar/editar, cor, somar nos totais, arquivar com desfazer, excluir, ajustar saldo), campo de valor estilo app de banco (`MoneyInput`), toasts (Claude).
- 02/10/2026: web, parte 3: lançamentos (lista por dia com seletor de mês, busca, filtros, totais do mês, previstos atenuados com "Confirmar") e o "+" (despesa/receita/transferência, valor grande, categorias mais usadas primeiro, Pix, conta usada por último, Hoje/Ontem/Outra, data futura vira previsto, desfazer), edição e exclusão (Claude).
- 02/10/2026: Início: `GET /dashboard?month=` (saldo das contas que somam nos totais, previsto no fim do mês, receitas x despesas efetivadas/previstas sem transferências e ajustes, previstos vencidos e dos próximos 7 dias) com `monthFlow` no core; tela com o cartão de saldo do protótipo, alerta de vencidos, próximos vencimentos e entradas/saídas do mês (Claude).
- 02/10/2026: PWA com `vite-plugin-pwa`: manifest (nome, cores, atalho "Novo lançamento"), ícones 192/512/maskable/apple-touch gerados do glifo da carteira, service worker que guarda só a casca do app (API sempre pela rede, `/api` fora do fallback) e se atualiza sozinho a cada deploy (Claude).
- 02/10/2026: produção atualizada (main `5f71f6a`): migrações 0001–0002 e seed aplicados, convite do Samuel criado. Fase 3: schema `credit_cards`, `invoices`, `invoice_payments`, `installment_plans`, FKs de `transactions` para cartão/fatura/parcelamento/pagamento e coluna `anticipated` (migração `0003`), com testes de restrições (Claude).
- 02/10/2026: API de cartões e faturas: CRUD de cartões com limite disponível, melhor dia e fatura atual; faturas por mês (criadas sob demanda) com saldo anterior encadeado (`invoiceLedger` no core), status recalculado e gravado, overrides de datas com reposicionamento de compras; compra e estorno no cartão via `POST /transactions` com `cardId`; pagar fatura total/parcial (despesa na conta + `invoice_payments`) e desfazer (Claude).
- 02/10/2026: cor principal azul-marinho (ADR-015). API de parcelamentos: prévia e criação no cartão (uma parcela por fatura, plano em andamento) e fora dele (carnê/boleto com ajuste de dia útil), painel com parcelas pagas/restantes e próxima, antecipação com desconto (estorno na fatura aberta) e cancelamento com estorno opcional das já faturadas; parcelas travadas para edição individual. Telas ainda faltam (Claude).
- 02/10/2026: telas de cartões: carrossel com fatura atual e limite disponível, melhor dia de compra, fatura por mês (status, fechamento/vencimento, saldo anterior, itens, pagamentos com desfazer), pagar fatura total/parcial, cadastro/edição/arquivo de cartão; parcelamentos ativos com progresso e tela do plano (antecipar com taxa, cancelar com estorno); no "+", conta ou cartão no mesmo campo, compra/estorno no cartão e "Parcelar" com prévia (Claude).
- 02/10/2026: carnê/boleto na tela: "Parcelar" também numa conta, com vencimento da 1ª parcela, ajuste para dia útil e prévia das datas; parcelas ficam previstas na conta. Tela "Parcelamentos e carnês" (ativos/quitados/cancelados) no menu Mais. **Fase 3 concluída** (Claude).
- 02/10/2026: **Fase 3 concluída** (PR #24). Recorrências: tabela `recurrences` e `transactions.recurrence_key` (migração 0004), prévia, criação com geração idempotente de 12 meses (conta ou cartão, salário em partes, valor variável estimado), edição "a partir de" (divide a recorrência) ou no lugar, metadados propagados, ocorrência editada fica `detached`, encerramento (Claude).
- 02/10/2026: produção atualizada (main `b7b8c82`, migração 0003: cartões e parcelamentos, cor azul). Tela "Fixas" (receitas e despesas fixas): lista por tipo com total mensal, criação/edição com regra do dia (dia fixo com ajuste, N-ésimo dia útil, último dia útil), semanal/anual/a cada N meses, salário em partes (percentuais, mês seguinte), valor variável, conta ou cartão, prévia das próximas ocorrências e "a partir de" na edição; filtro "A receber" em Lançamentos. API: recorrência pode começar antes do saldo inicial da conta (ocorrências anteriores são puladas) (Claude).
- 02/10/2026: confirmar previsto com valor real: itens estimados (conta variável) mostram "Estimado" e "Informar valor real" na lista, que efetiva com o valor digitado; campo de valor sugerido é substituído ao digitar (`typedCents`, também no pagar fatura e ajustar saldo). Botão "Repetir" no + cria uma recorrência mensal no dia da data (conta ou cartão) e confirma a ocorrência de hoje se já foi paga (Claude).
- 02/10/2026: pg-boss (schema `pgboss`) iniciado pela API; job `recurrences-generate` diário às 02:00 (São Paulo) e na subida, estende a janela de 12 meses de todas as recorrências ativas (idempotente); `RUN_JOBS=false` desliga; testado no bundle CJS (Claude).
- 02/10/2026: Planejamento: `GET /projection?months=` (core `projectCashFlow` com previstos das contas e faturas a pagar) e tela com menor saldo previsto, alerta de meses negativos, gráfico de saldo no fim de cada mês e de entradas x saídas (SVG próprio, paleta validada pela skill dataviz, tooltip, tabela), detalhe do mês e 6/12/24 meses. **Fase 4 concluída** (Claude).
- 02/10/2026: **Fase 4 concluída** (PR #29). Fase 5: schema `debts`, `debt_phases`, `debt_installments`, `debt_events`, `index_values` e FK `transactions.debt_installment_id` (migração 0005); taxas e índices em `numeric` lidos como número (não são dinheiro) (Claude).
- 02/10/2026: produção atualizada (main `2bb5b97`: Fase 4 e migração 0005); publicação automática registrada em arquitetura.md. API de dívidas: prévia, cadastro de todos os sistemas e fases (imóvel na planta com entrada, intermediárias, juros de obra até a entrega e financiamento depois dela), dívida em andamento (parcelas já pagas), previstos por parcela na conta ou na fatura, a receber quando me devem, painel geral e por fase, patrimônio líquido, cancelamento. Telas ainda faltam (Claude).
- 02/10/2026: telas de dívidas: lista (você deve / te devem / quitadas) com progresso e próxima parcela; cadastro por tipo (empréstimo, financiamento, imóvel na planta com modelo de 4 fases, pessoa, cartão, cartão de outra pessoa...) com editor de fases por sistema (parcelas fixas, Price/SAC com taxa ao mês ou ao ano, juros de obra até a entrega, intermediárias), pago com conta ou cartão, parcelas já pagas e prévia do cronograma; painel com falta pagar, % quitado, para quitar hoje, juros, patrimônio, fases e cronograma (Claude).
- 02/10/2026: dívidas: pagar parcela (atrasada, parcial ou adiantada com desconto por taxa), amortização extraordinária (menos parcelas ou parcela menor), quitação total, com lançamento na conta, eventos e previstos refeitos; botões "Pagar/Receber" no cronograma e cartões "Amortizar" e "Quitar" no painel. Fluxo novo: a IA mescla na `main` sozinha e publica em lotes (Claude).
- 02/10/2026: casos especiais de dívida (RN 6.6): valor recebido/emprestado lançado na conta com a categoria técnica "Empréstimo" (`moneyAccountId`), empréstimo no cartão exige o cartão, cartão de outra pessoa não aceita cartão próprio; o Início deixou de contar categorias técnicas (pagamento de fatura, ajuste, transferência, empréstimo) como receita/despesa, o que também tirava a contagem dupla de compra no cartão + pagamento da fatura (Claude).
- 02/10/2026: imóvel na planta: mudar a entrega das chaves refaz as parcelas pendentes dos juros de obra e do financiamento; valor real do mês nos juros de obra; índices mensais (`/index-values`) e correção das parcelas pendentes da fase; seção "Imóvel" no painel da dívida. **Fase 5 concluída** (Claude).
- 02/10/2026: **Fase 5 concluída e publicada** (main `66ea168`). Fase 6: tabelas `push_subscriptions`, `notification_settings`, `notifications` (migração 0006); API de chave VAPID, inscrição, teste, preferências por tipo com dias de antecedência e horário de silêncio, central (listar/ler); service worker com push; tela Configurações (ligar/desligar no aparelho, teste, avisos); chaves VAPID de produção geradas no `infra/.env` (Claude).
- 03/10/2026: alertas (RN 9) com regra no core (`buildAlerts`, `inQuietHours`), job diário às 08:00 e envio de hora em hora respeitando o silêncio; sino com contador e central de notificações. Itens novos da Fase 6 pedidos pelo Samuel (cadastro de dívida guiado, entrega incerta, salário variável, lembretes) (Claude).
- 03/10/2026: salário variável (receita com valor estimado, também em partes). Cadastro de dívida guiado ("Começando agora" / "Já estou pagando" com o que o app do banco mostra, `principalFromPayment` no core, avançado recolhido); imóvel com previsão de entrega + prazo do contrato e "Recebi as chaves" (migração 0007) (Claude).
- 03/10/2026: lembretes e checklist (`reminders`, migração 0008; `nextReminderAt` no core), aviso no horário pelo job de envio (agora a cada 5 minutos), tela "Lembretes" (Claude).
- 03/10/2026: lançamentos offline: sem conexão, receita/despesa/compra no cartão do "+" fica numa fila no aparelho e é enviada quando a internet volta (faixa "Sem conexão"); mutações não pausam offline. **Fase 6 concluída** (Claude).
- 03/10/2026: orçamentos por categoria: `packages/core/budgets` (faixas de 80%/100%, sobra acumulada, alertas), tabela `budgets` (migração 0009), `GET/PUT/DELETE /budgets`, aviso `budget` no job diário (uma vez por categoria, mês e faixa) e tela "Orçamentos" no menu Mais (Claude).
- 03/10/2026: metas: `packages/core/goals` (`goalProgress`), tabela `goals` (migração 0010), `GET/POST/PATCH/DELETE /goals` e `POST /goals/:id/deposit`, tela "Metas" no menu Mais (Claude).
- 03/10/2026: relatórios: `packages/core/reports` (`categoryBreakdown`, `savingsRate`, `netWorth`), `GET /reports/by-category|monthly|net-worth` e tela "Relatórios" (categorias, mensal com gráfico, patrimônio, dívidas) no menu Mais (Claude).
- 03/10/2026: comprovantes: tabela `attachments` (migração 0011, ADR-016), `GET/POST /transactions/:id/attachments` (corpo cru, `?name=`), `GET /attachments/:id/file`, `DELETE /attachments/:id`; seção "Comprovantes" na edição do lançamento, com foto reduzida no aparelho (Claude).
- 03/10/2026: importação de extrato: `packages/core/import` (OFX, CSV, chave de deduplicação, regras), `transactions.import_key` e `category_rules` (migração 0012), `POST /import/preview|commit`, `GET/POST/DELETE /category-rules` e tela "Importar extrato" (Claude).
- 03/10/2026: exportação: `packages/core/export` (CSV seguro), `GET /export?format=csv|xlsx|json` (dependência `exceljs`, gratuita) e tela "Exportar dados" (Claude).
- 03/10/2026: histórico de alterações: tabela `audit_log` (migração 0013), registro automático das escritas do espaço, `GET /audit-log` (cursor) e tela "Histórico de alterações" (Claude).
- 03/10/2026: bloqueio por PIN: `PUT/DELETE /api/me/pin`, `POST /api/me/pin/verify`, `pinEnabled` em `/api/me`, tela de bloqueio e cartão "Bloqueio por PIN" em Configurações (Claude).
- 03/10/2026: verificação em duas etapas (TOTP + códigos de backup): plugin two-factor, tabela `two_factors` e `users.two_factor_enabled` (migração 0014), segunda etapa no login e cartão em Configurações com QR code (dependência `qrcode` no front) (Claude).
- 03/10/2026: passkeys: plugin passkey, tabela `passkeys` (migração 0015), botão "Entrar com chave de acesso" no login e cartão "Chaves de acesso" em Configurações (dependência `@simplewebauthn/browser`). **Fase 7 concluída** (Claude).
- 03/10/2026: espaço compartilhado: `POST /api/spaces`, `PATCH /api/spaces/:id`, membros (listar/remover/sair), `POST /api/invites/accept`, `PUT /api/me/active-space`, `GET /api/consolidated`; seletor de espaço no topo, tela "Espaços e membros" e cartão "Todos os espaços" no Início (Claude).
- 03/10/2026: divisão do casal: tabelas `transaction_splits` e `space_settlements` (migração 0016), `PUT/GET /transactions/:id/split`, `GET/PUT /split-settings`, `GET /couple/balance`, `POST/DELETE /couple/settlements`; seção "Dividir com o espaço" na edição da despesa e tela "Divisão do espaço (casal)" (Claude).
- 03/10/2026: racha: tabelas `split_groups`, `split_participants`, `split_expenses`, `split_expense_payers`, `split_expense_shares`, `split_settlements` (migração 0017), API `/api/split-groups/*` (grupos, participantes, entrar com código, despesas, saldos com simplificação, acertos) e telas "Racha entre amigos" e do grupo (Claude).
- 03/10/2026: integração do racha com o espaço pessoal: `split_group_links` e `split_expense_postings` (migração 0018), `GET/PUT/DELETE /api/split-groups/:id/link` e `POST .../link/sync`, sincronização automática das despesas do grupo e cartão "No meu espaço pessoal" na tela do grupo. **Fase 8 concluída** (Claude).
- 03/10/2026: ajustes de uso: botão de copiar na chave do 2FA e nos códigos de backup; tela "Convidar pessoas" (gerar, copiar/enviar, cancelar convites; `DELETE /api/invites/:id`); tela de Categorias (criar, editar, cor, ícone, subcategoria, arquivar, excluir); metas viram cofrinho (migração 0019, ADR-017); padrão de "voltar" e rolagem (ADR-018) (Claude).
- 03/10/2026: índices automáticos: `packages/core/indexes` (leitura do SGS/BCB e SIDRA/IBGE), `index_values.source` (migração 0020), job `indexes-sync`, `POST /index-values/sync` e botão "Buscar índices no Banco Central/IBGE" com valor do mês preenchido na correção da dívida (Claude).
- 03/10/2026: simuladores: `packages/core/simulators` (oferta parcelada, taxa embutida, à vista x parcelado, impacto no saldo), `POST /debts/:id/simulate` e tela "Simuladores" (compra parcelada e quitar dívida) no menu Mais (Claude).
- 03/10/2026: resumos por push: `packages/core/summaries`, tipos `weekly_summary`/`monthly_summary` (migração 0021), `generateSummaries` no job das 08:00 e opções em Configurações (Claude).
- 03/10/2026: Android: decisão de **não** empacotar (ADR-019) porque o PWA já instala e recebe push; manifest ganhou `id` e `categories`; guia `docs/instalar-no-celular.md`. **Fase 9 concluída** (Claude).
- 03/10/2026: busca de índices também na subida da API e às 15:30; `api.bcb.gov.br` fora do ar na publicação (ver Dúvidas em aberto) (Claude).
- 03/10/2026: ajustes de uso (2): campos numéricos sem setinhas (`IntegerInput`/`DecimalInput`: teclado numérico, dá para apagar e digitar 21, valor só aceito dentro do mínimo e máximo); tema padrão claro (escuro e automático em Mais); simulador reorganizado para celular (resultado em destaque, mês a mês e comparação à vista recolhidos); botão "Copiar link" nos convites; excluir conta (`POST /api/me/delete`, senha + EXCLUIR; recusa se é dono de espaço compartilhado com outros membros; apaga o espaço pessoal; no racha herda o criador) (Claude).
- 03/10/2026: Fase 10 (parte 1): IPEADATA como reserva dos índices (`parseIpeaSeries`); dívidas: desconto em valor ao pagar adiantado, `POST /debts/:id/advance` (`planAdvance` no core), painel com ações no topo, editar dados, observações, selo de atraso e ordem na lista, simulador abre na dívida (`/simuladores?divida=`); cadastro de imóvel com as partes do contrato marcadas pela pessoa (financiamento padrão SAC, sem índice) e parcelas vencidas como pagas (Claude).
- 03/10/2026: menu "Mais" em quatro grupos (Dia a dia, Planejar e acompanhar, Dividir com pessoas, Dados e configurações), cada item com uma descrição curta (Claude).
- 03/10/2026: primeiros passos no Início (`OnboardingCard`, `lib/onboarding.ts`), `user_settings.onboarding` (migração 0022), `PUT /api/me/onboarding`; "Cadastrar salário" abre `/fixas/nova?tipo=receita` (Claude).
- 03/10/2026: espaços: `POST /api/spaces/:id/transfer` e `DELETE /api/spaces/:id` (com o nome para confirmar), coroa "passar a posse" e "Excluir este espaço" na tela, textos dos dois convites; racha deixa de lançar em espaço do qual a pessoa saiu (Claude).
- 03/10/2026: troca de domínio preparada: `infra/cloudflared/add-hostname.sh <hostname>` (antes `add-financas-hostname.sh`), `REDIRECT_HOSTS` (a API responde 301 do domínio antigo para `APP_URL`) e roteiro `docs/trocar-dominio.md` (Claude).
- 03/10/2026: esqueci a senha: `sendResetPassword` com SMTP opcional (`SMTP_URL`/`MAIL_FROM`, nodemailer), link direto para `/redefinir-senha`, sessões encerradas ao trocar, `--reset-link email` no servidor (24 h), `GET /api/auth-features` e telas "Esqueci a senha" e "Escolha uma senha nova" (Claude).
- 03/10/2026: e-mail ligado em produção (Gmail do FinApp, teste de envio OK); páginas públicas de privacidade e termos (`pages/legal/LegalPages.tsx`; responsável "FinApp" (sem nome pessoal, a pedido do Samuel), contato `contato.finappoficial@gmail.com`), links no login, aviso no cadastro e item em Mais. Ao mudar algo que a política descreve (dados guardados, serviços de terceiros, retenção do backup), atualize o texto e a data da versão (Claude).
- 03/10/2026: `isPastDue` no core (atrasado só depois do 1º dia útil a partir do vencimento) em dívidas, faturas, avisos e Início; "Ajustar saldo" com a opção "a diferença é rendimento" (receita em Rendimentos; marcada por padrão em investimento/poupança); termos e privacidade sem nome pessoal (Claude).
- 03/10/2026: correção: "Confirmar" em Lançamentos numa parcela de dívida agora paga a parcela (antes só o dinheiro saía e a dívida continuava a pagar); dívida no cartão marca como pagas as parcelas já na fatura e não as lança em dobro ao refazer os previstos; job diário efetiva as que vencem (Claude).
- 03/10/2026: importação com conciliação (confirma previstos, liga lançamentos feitos à mão, `matchId` no commit, contadores `matched`/`confirmed`/`linked`) e **fatura de cartão** (CSV/OFX por cartão e mês, pagamento da fatura ignorado, índice único `card_id + import_key`, migração 0023); guia "Como funciona" na tela (Claude).
- 03/10/2026: parcelado em andamento na tela ("Compra nova" / "Já estou pagando" no Parcelar, valor da parcela ou total, parcela atual; botão em Parcelamentos com `/lancar?parcelado=andamento`); "Já pago" do plano conta as parcelas anteriores (Claude).
- 03/10/2026: ajustes de uso (3): Início com "Cartões e dívidas" (fatura fechada a pagar ou a aberta de cada cartão, total devido e próxima parcela); compra/parcela no cartão em Lançamentos mostra "Na fatura" sem "Confirmar"; "Pago com" da dívida começa na primeira conta (antes "Só acompanhar" escondia as parcelas do Planejamento); valores não quebram linha (Claude).
- 03/10/2026: backup externo ligado: `OFFSITE_REMOTE=gdrive:finapp-backup` (Drive do contato.finappoficial, escopo `drive.file`), `rclone.conf` em `/srv/finapp-backups/rclone`; primeira cópia feita e restauração conferida a partir do Drive (restic snapshots + pg_restore -l) (Claude).
- 03/10/2026: conciliação mais tolerante (previsto até 10 dias; parcela de dívida/carnê aceita até 30% de diferença: correção, juros de atraso, desconto); Lançamentos filtra por conta **ou cartão** e por categoria (com subcategorias); passo "Importe os extratos e as faturas" nos primeiros passos (`dashboard.hasImports`); dica "cadastre cada compromisso uma vez só" na importação (Claude).
- 03/10/2026: importação traz também itens de antes do começo da conta ("Trazer também", `extendStart`: recua `initial_date` e recalcula o saldo inicial sem mudar o saldo de hoje); rodapé da importação com plural e botão em linha própria (Claude).
- 28/12/2026: diagnóstico pós-pausa (código + dados de produção, só leitura) e plano das Fases 11–16 em `docs/plano-fase-11.md` (bugs de parcelas de cartão sempre previstas, previsto do Início sem faturas, parcelamento deslocado no Mercado Pago, importação de transferências/pagamento de fatura, "Colocar em dia", caixinhas, IA local) (Claude Opus via Antigravity).
- 28/12/2026: 11.1: job `settleDueCardItems` (`jobs/card-items.ts`, substitui `settleDueCardInstallments`) efetiva itens de fatura na data; Início ignora itens de fatura em vencidos e próximos vencimentos; RN 4 e ADR-020 (Claude Sonnet via Antigravity).
- 28/12/2026: 11.10: `apps/api/src/test/consistency.test.ts` confere relatórios por categoria, relatório mensal e orçamentos por mês de fatura (parcelas e compras de cartão) e que itens de cartão não aparecem como vencidos no Início; a igualdade Início x Planejamento ficou como `it.todo` até a 11.2 (Claude Sonnet via Antigravity).
- 28/12/2026: 11.2: `collectProjectionEntries` extraído em `modules/projection/service.ts` e reutilizado em `buildDashboard`; `Dashboard` ganha `toPay` e `upcomingInvoices`; Início exibe `toPay` da API e faturas a vencer nos próximos 7 dias com link; teste de igualdade Início x Planejamento ativado em `consistency.test.ts`; RN 1, RN 7 e ADR-021.
- 28/12/2026: 11.3: `ProjectionMonth.overdue` no core (`projectCashFlow` com `today` e `isPastDue`), schema e API; tela de Planejamento destaca o total vencido e não confirmado com atalho para resolver; RN 7.
- 28/12/2026: 11.4: `classifyPlannedTransfer` no core e suporte a transferências previstas cruzando `include_in_totals` em `collectProjectionEntries` (vale para Planejamento e Início); RN 7.
- 28/12/2026: 11.5: `isInvoicePaymentLine` no core ganha modo `account` (padrões Nubank/MP/Inter/Caixa, protegendo contas de consumo); importação de extrato de conta marca pagamento de fatura com a categoria técnica `invoice_payment` (fora dos relatórios, sem criar regra); RN 12.
- 28/12/2026: 11.6 e 11.7: `unpaidInvoices` e `invoiceToPay` no core; `Card` devolve `invoiceToPay` e `unpaidCount`; `CardsPage` abre na fatura mais antiga em aberto, exibe linha do tempo por status, faixa de múltiplas faturas em aberto, aviso ao tentar pagar fatura mais nova com anterior em aberto, botão "Já paguei pelo app do banco" e aviso quando falta conta de pagamento padrão; `HomeObligations` usa `invoiceToPay`.
- 28/12/2026: 11.8: `Transaction` enriquecido com `debtId`, `invoiceMonth` e `invoiceCardId` (`enrichTransactions`); `GET /projection/month/:ym` lista itens previstos do mês; `lib/links.ts` (`transactionHref`, `projectionItemHref`, `categoryReportHref`) com testes; Início, Lançamentos (aceita `?mes=&categoria=&tipo=`), Cartões, Edição (faixa contextual), Relatórios (toque na categoria) e Planejamento (itens clicáveis no detalhe do mês).
- 28/12/2026: 11.9: `replanCardInstallments` e `anchorInvoiceMonth` no core; `PATCH /installment-plans/:id` (com `?preview=1`, impacto por fatura e aviso de fatura já paga) e `POST /installment-plans` ancorado; tela do plano com "Editar", "Já estou pagando" com seletor de fatura (mês, vencimento e estado), cancelados escondidos por padrão em Parcelamentos; RN 5.3 e ADR-022. **Fase 11 concluída.**
- 28/12/2026: 12.1: classificador determinístico `classifyStatementLine` + `BRAZILIAN_BANKS` + `parseCardInstallment` em `packages/core/src/import/classify.ts`; migração `0024_import_classifier.sql` (`accounts.bank_code`, `accounts.account_hint`, `user_settings.self_identifiers`); `PUT /api/me/self-identifiers` (fora do audit log); `POST /import/preview` devolve `classification`; telas de Conta, Configurações e Importar atualizadas.
- 28/12/2026: 12.2: importação cria par `transfer_out`/`transfer_in` efetivado para `own_transfer` (com seletor de conta, "Cadastrar conta" ou "Tratar como despesa/receita"), `reconcileStatement` e `POST /import/commit` conciliam `transfer_in`/`transfer_out` sem duplicar ao importar o outro extrato; `POST /transactions/:id/convert-transfer` e cartão "Converter em transferência" na edição.
- 28/12/2026: 12.3: serviço `payInvoice` extraído em `modules/cards/service.ts`, `matchInvoiceCandidate` no core; importação de extrato de conta sugere e dá baixa na fatura candidata (sem entrar nos relatórios); `POST /transactions/:id/convert-invoice-payment` e cartão "Converter em pagamento de fatura" na edição.
- 28/12/2026: 12.4: `findShiftedInstallmentPlan` no core; importação de fatura de cartão cria parcelamentos k..N ancorados na fatura atual (descrição limpa + categoria por regra), liga parcelas seguintes sem duplicar e sugere corrigir posição de planos deslocados (`replanPlan`).
- 28/12/2026: 12.5: `parseOFX` lê `<LEDGERBAL>` (`BALAMT`/`DTASOF`), `explainBalanceGap` no core procura combinações de 1–3 itens que fecham a diferença; migração `0025_account_reconciled.sql` (`accounts.last_reconciled_at`, `last_reconciled_balance`); `POST /import/balance-check` e componente `BalanceCheckCard` (prévia OFX, CSV com saldo manual, ações rápidas e ajuste/rendimento).
- 28/12/2026: 12.7: migração `0026_pg_trgm.sql` (`pg_trgm` + índice GIN em `lower(description)`); `POST /import/preview` sugere categoria pelo histórico (`similarity >= 0.5`) com motivo e oferece criar regra após 3 ocorrências (`suggestRule`).
- 28/12/2026: 12.6: `catchUpStatus` em `packages/core/src/catchup`, `GET /catch-up` e `POST /catch-up/settle-batch`; cartão "Colocar em dia" no Início e assistente guiado `/em-dia` em 6 passos (ordem sugerida, cartões, contas, previstos vencidos por mês com lote, valores variáveis e conferência final).
- 28/12/2026: 12.8: aviso push opcional `import_reminder` (desligado por padrão, padrão 15 dias; migração `0027_import_reminder.sql`) no core, job diário e Configurações. **Fase 12 concluída.**
- 28/12/2026: 13.1: caixinhas dentro das contas (`accounts.parent_account_id` 1 nível herdando `include_in_totals`, `goals.track_account_balance`, migração `0028_account_pockets.sql`, ADR-023); `aggregateAccountBalances` no core; `AccountsPage` com "Disponível · Guardado", Guardar/Resgatar e "+ Nova caixinha"; `GoalsPage` com acompanhamento automático do saldo da caixinha; importação reconhece `reserve_move` como transferência para a caixinha (por nome, histórico ou caixinha única).
- 28/12/2026: 13.2: transferência recorrente (`recurrences.type = 'transfer'`, `to_account_id`, migração `0029_recurring_transfers.sql`); `materialize` gera pares previstos `transfer_out`/`transfer_in` com `recurrence_key` `#out`/`#in` (confirmar efetiva as duas pernas, excluir uma ocorrência não recria); suporte completo em `RecurrenceFormPage` e `RecurrencesPage`.
- 28/12/2026: 13.3: cobertura de débitos (`coverageGaps` no core, `accounts.pass_through` e tipo de alerta `coverage` na migração `0030_pass_through_and_coverage.sql`); `collectCoverageGaps` cobre previstos de conta e faturas na conta de pagamento; Início exibe `CoverageGapsCard` com transferência em um toque (hoje ou agendada) e job diário envia alerta push `coverage`. **Fase 13 concluída.**
- 28/12/2026: 14.1: Início revisado (`lowestProjectedBalance` no core; `buildDashboard` usa `totalsByMonth` por competência para Entradas/Saídas e `topCategories` top 5 igual aos Relatórios, além de `overBudget` e `lowestBalance60d`); `Home.tsx` reorganizado nas 6 seções (Hero, "Precisa da sua atenção", Próximos 7 dias, Cartões e dívidas, Gastos por categoria + resumo mensal, Menor saldo previsto em 60 dias).
- 28/12/2026: 14.2: `GET /commitments?from=&to=` agregando faturas (com parcelas dentro), carnês, dívidas e fixas; tela `/compromissos` (`CommitmentsPage.tsx`) com seção Atrasados no topo, agrupamento por mês e filtros em chips; `PlansPage.tsx` com resumo mensal, filtros por situação/cartão/conta e ordenação ("Termina primeiro", "Maior parcela").
- 28/12/2026: 14.3: Planejamento mais honesto (`averageSpotCardSpend` e `applyPropertyWorstCase` no core; `GET /projection` e `GET /projection/month/:ym` aceitam `includeCardAverage` e `propertyWorstCase`; `PlanningPage` com opção "Incluir gasto médio do cartão" ligada por padrão, opção "Pior caso do imóvel" quando aplicável, selo "Estimado" nos itens e seção recolhida "Como calculamos").
- 28/12/2026: 14.4: Lançamentos com filtro "Atrasados" (`GET /transactions?overdue=true` e `?atrasados=1`) e seleção múltipla (`POST /transactions/batch` com confirmar, trocar categoria e excluir em lote). **Fase 14 concluída.**
- 29/12/2026: 15.1–15.9 (ADR-024, detalhe em `docs/fase-15-ia.md`): Ollama local no compose (`profiles: ['ai']`, `cpus: '4.0'`, `mem_limit: 6g`, `OLLAMA_NO_CLOUD=1`, somente rede interna), benchmark real elegendo `qwen3.5:4b` com `think: false`; camada de provedor desacoplada (`none`/`ollama`) com mascaramento PII e `GET /api/ai/status`; migração `0031_special_movements.sql` (reembolso líquido abatendo despesa original, terceiros em trânsito neutralizados no patrimônio, empréstimos via `import/commit`); migração `0032_ai_import_batches.sql` (sugestões assíncronas em pacotes de 10 linhas na importação e `/em-dia`); reconhecimento de recorrências variáveis, alertas comportamentais e simulador "E se…" (`/analises`); lançamento por linguagem natural determinístico + IA reserva (`/lancar`); assistente conversacional com 8 ferramentas somente-leitura (`/assistente`); importação de extratos em PDF (`unpdf` + parser brasileiro + IA reserva). **Fase 15 concluída.**
- 29/12/2026: 17.1–17.2 (`docs/plano-fase-17-18.md`): seletor "Fatura de" ampliado para 12 meses + `<input type="month">` livre em `/importar`, fluxo de retorno `?retorno=/em-dia`, contadores clicáveis no topo e botão "Ver fatura" em `/em-dia`; classes CSS oficiais em `app.css` (`.inline-bar`, `.ai-badge`, `.chat-*`, `.home-shortcuts`, `.pattern-row`); seletor de despesa original para reembolso em `EntryForm`/`EntryPages` e seletor de natureza especial na importação de conta; pré-preenchimento de `/fixas/nova` a partir de `/analises`. **Fase 17 concluída.**
- 29/12/2026: 18.1–18.5 (`docs/plano-fase-17-18.md`, `docs/fase-15-ia.md`): migração `0033_ai_memories_and_chat.sql` (`ai_memories`, `ai_conversations`, `ai_messages` com `DEFAULT gen_random_uuid()`), memória e aprendizado individual isolados por `(space_id, user_id)` em espaços compartilhados; chat persistente e aba Memória em `/assistente`, atalhos na Home e orientação IA sob demanda em `/em-dia`; leitura de comprovantes Pix/cupons por imagem via visão local `qwen3.5:4b` (`37,7 s`, `3,68 GiB / 6 GiB`, 4/4 exato, redimensionamento no browser máx. 1024 px); sugestões determinísticas de orçamentos (`suggestBudgets`, `GET /budgets/suggestions`, UI em `BudgetsPage.tsx`) e enriquecimento opcional de 1 frase nos resumos semanal/mensal de push com fallback silencioso. **Fase 18 concluída.**
- 29/12/2026: melhoria pós-uso (baixa de fatura histórica + velocidade/guardrails/UX do chat): opção `alreadyReflectedInBalance` em `POST /cards/:id/invoices/:month/payments` (marca fatura anterior a `initial_date` como paga sem mexer no saldo); tuning do Ollama (`KEEP_ALIVE=30m`, `FLASH_ATTENTION=1`, `KV_CACHE_TYPE=q8_0`), `guardrails.ts` (bloqueio de segurança/off-topic, respostas instantâneas, seleção enxuta de ferramentas, `num_ctx: 2048`), renderizador Markdown seguro, redesign do chat, atalhos no topo/sidebar/início da Home, remoção de referências a modelos na UI e explicação extra no Planejamento.
- 29/12/2026: PDF Caixa/Mercado Pago + super otimização IA + chat flutuante global: `parseBrazilianPdfStatement` suporta 2 colunas (`valor + saldo` Caixa/BB/Itaú) e faturas Mercado Pago PDF; `finapp-ollama` ampliado para `cpus: '6.0'` e `mem_limit: 7g`; 4 novos fast-paths instantâneos, pré-busca paralela + streaming SSE (`POST /assistant/ask-stream`); `AssistantProvider` em segundo plano com `FloatingAssistant` (card desktop + bottom sheet mobile), `ChatPanel` responsivo com variáveis WCAG de `tokens.css` e `AiLoadingBanner` com cronômetro em todos os pontos de espera da IA.
- 29/12/2026: correção de fatura PDF + ações no chat: `parseBrazilianPdfStatement` aceita `{ invert }` (`invert: true` automático para PDF de cartão + toggle visível); selos de ferramentas clicáveis; `<select>` substituído por popover **Histórico** + continuidade automática da última conversa; regra de ortografia PT-BR nos prompts; ações conversacionais `create_entry` e `create_reminder` com card editável de confirmação explícita (`ActionConfirmCard.tsx`, zero gravação automática).
