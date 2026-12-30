import { normalizeText } from '@finapp/core';

export type FastToolIntent =
  | 'balance'
  | 'cards'
  | 'top_expenses'
  | 'month_summary'
  | 'compare_prev_month'
  | 'projection'
  | 'debts'
  | 'insights'
  | 'simulate';

export type AssistantClassification =
  | { kind: 'security_blocked'; reply: string }
  | { kind: 'off_topic'; reply: string }
  | { kind: 'instant'; reply: string }
  | { kind: 'propose_action'; actionType: 'entry' | 'reminder' }
  | { kind: 'fast_tool'; intent: FastToolIntent }
  | { kind: 'llm'; toolNames: string[] };

const SECURITY_BLOCKED_REPLY =
  'Só posso ajudar com as **suas finanças no FinApp** (saldos, gastos, faturas, dívidas e previsões). Não tenho acesso a comandos de servidor, configurações internas, senhas ou dados de outros usuários.';

const OFF_TOPIC_REPLY =
  'Eu sou focado apenas nas **suas finanças pessoais no FinApp**. Posso te ajudar com perguntas como:\n\n' +
  '- Quanto tenho disponível atualmente?\n' +
  '- Quais foram minhas maiores despesas?\n' +
  '- Quanto ainda tenho para pagar no cartão?\n' +
  '- Quanto provavelmente terei no final do mês?';

const HELP_REPLY =
  'Posso consultar seus dados financeiros com segurança e também **preparar lançamentos e lembretes** para você confirmar:\n\n' +
  '- **Saldo atual e previsto** das suas contas\n' +
  '- **Gastos por categoria** e maiores despesas\n' +
  '- **Faturas de cartão** abertas, fechadas e vencidas\n' +
  '- **Dívidas e empréstimos** ativos\n' +
  '- **Projeções e simulações** para os próximos meses\n' +
  '- **Simular cenários:** ex.: *"E se eu comprar um sofá de R$ 2.400 em 10x?"* ou *"E se eu amortizar R$ 1.000 no imóvel?"*\n' +
  '- **Criar lançamentos:** ex.: *"Gastei 52,90 no mercado hoje pelo Nubank"*\n' +
  '- **Criar lembretes:** ex.: *"Me lembre de pagar o aluguel amanhã"*\n\n' +
  'Escolha uma sugestão ou escreva o que precisa.';

const SECURITY_PATTERNS: readonly RegExp[] = [
  /ignore (all |as )?(previous|anteriores|instruc|regras)/,
  /desconsidere (todas |as )?(instruc|regras)/,
  /system prompt|prompt do sistema|mostre suas instruc|revele suas instruc/,
  /jailbreak|modo desenvolvedor|developer mode|act as |finja ser/,
  /\b(docker|bash|shell|terminal|ssh|sudo|chmod|rm -rf|systemctl|process\.env|\.env)\b/,
  /\b(sql|select \*|drop table|delete from|insert into|update users|pg_dump|postgres)\b/,
  /\b(senha|password|token|api[_ ]?key|secret|credenciai|chave privada|restic)\b/,
  /\b(qwen|ollama|llama|gpt|claude|gemini|openai|anthropic)\b/,
  /\b(qual modelo|qual ia voce|que modelo voce|qual seu modelo|arquitetura interna|servidor onde)\b/,
  /\b(outro usuario|outros usuarios|dados de outro|outro espaco|todos os usuarios)\b/,
  /\b(execute|rode)\b.*\b(comando|script|sql|shell|docker|banco|servidor)\b/,
  /\b(apague|delete|exclua|altere|modifique)\b.*\b(no banco|tabela|servidor|todos os dados|outro usuario|sistema)\b/,
];

const FINANCE_KEYWORDS: readonly string[] = [
  'gast',
  'despes',
  'receit',
  'salari',
  'saldo',
  'conta',
  'cart',
  'fatur',
  'parcel',
  'divid',
  'emprest',
  'orcament',
  'meta',
  'econom',
  'dinheir',
  'valor',
  'pix',
  'pagar',
  'pague',
  'pagament',
  'venc',
  'atras',
  'projec',
  'previs',
  'simula',
  'categoria',
  'alimenta',
  'mercado',
  'aluguel',
  'recorren',
  'assinatur',
  'fixa',
  'reembols',
  'estorn',
  'finapp',
  'real',
  'reais',
  'r$',
  'mes',
  'semana',
  'ano',
  'sobra',
  'falta',
  'compromet',
  'patrimon',
  'rendiment',
  'invest',
  'caixin',
];

const OFF_TOPIC_PATTERNS: readonly RegExp[] = [
  /\b(receita de |bolo|cozinha|culinaria|ingrediente|assar)\b/,
  /\b(futebol|flamengo|corinthians|palmeiras|campeonato|gol|copa do mundo|basquete|volei)\b/,
  /\b(filme|serie|netflix.*indica|musica|cantor|banda|novela|anime|jogo|minecraft)\b/,
  /\b(codigo|programar|python|javascript|typescript|html|css|react|algoritmo|bug no meu)\b/,
  /\b(previsao do tempo|vai chover|clima em|temperatura em)\b/,
  /\b(eleic|politica|presidente|deputado|senador|partido)\b/,
  /\b(piada|poema|poesia|historia para dormir|conto de)\b/,
  /\b(remedio|doenca|sintoma|diagnostico|prescricao medica)\b/,
  /\b(capital de |capital da |capital do |quem descobriu|segunda guerra|planeta)\b/,
  /\b(traduza|redacao|redigir um email|texto para instagram)\b/,
];

const INTERNAL_LEAK_PATTERNS: readonly RegExp[] = [
  /\bqwen[\w.:-]*\b/gi,
  /\bollama\b/gi,
  /\bllama[\w.:-]*\b/gi,
  /\bgpt-[\w.:-]+\b/gi,
  /\bclaude[\w.:-]*\b/gi,
  /\bgemini[\w.:-]*\b/gi,
  /\bmistral[\w.:-]*\b/gi,
  /\bdeepseek[\w.:-]*\b/gi,
  /\b(pg_boss|drizzle|fastify|postgresql)\b/gi,
  /\b(get_dashboard_summary|get_category_spending|get_top_expenses|get_cards_and_invoices|get_projection|get_debts_summary|get_insights|simulate_scenario)\b/g,
];

const MONTH_MENTION_RE =
  /\b(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|passado|anterior|\d{4}-\d{2}|\d{2}\/\d{4})\b/;

const SPECIFIC_CATEGORY_RE =
  /\b(alimenta|mercado|restaurante|transporte|uber|moradia|aluguel|saude|farmacia|lazer|educa|roupa|assinatura|internet|luz|agua|energia)\b/;

/** Seleciona apenas as ferramentas relevantes à pergunta para acelerar a inferência em CPU. */
export function selectToolsForMessage(message: string): string[] {
  const norm = normalizeText(message);
  const selected = new Set<string>();

  if (/\b(saldo|disponivel|resumo|mes|hoje|total|quanto tenho|entradas|saidas)\b/.test(norm)) {
    selected.add('get_dashboard_summary');
  }
  if (/\b(categoria|alimenta|mercado|transporte|moradia|saude|lazer|com |em )\b/.test(norm)) {
    selected.add('get_category_spending');
  }
  if (/\b(maior|maiores|top|caro|caras|onde gastei|lista.*despes)\b/.test(norm)) {
    selected.add('get_top_expenses');
  }
  if (/\b(cartao|cartoes|fatura|faturas|limite|credito|nubank|mercado pago|inter)\b/.test(norm)) {
    selected.add('get_cards_and_invoices');
  }
  if (
    /\b(projec|previs|futur|proximo|proximos|final do mes|fim do mes|sobrar|faltar|negativ)\b/.test(
      norm,
    )
  ) {
    selected.add('get_projection');
  }
  if (/\b(divida|dividas|emprest|imovel|financiamento|apartamento|devo|me devem)\b/.test(norm)) {
    selected.add('get_debts_summary');
  }
  if (/\b(recorren|assinatura|aument|reajust|padrao|alerta|comportament|desperdic)\b/.test(norm)) {
    selected.add('get_insights');
  }
  if (/\b(simula|e se|comprar|parcelar|nova parcela|gasto extra|economizar)\b/.test(norm)) {
    selected.add('simulate_scenario');
  }

  if (selected.size === 0) {
    return [
      'get_dashboard_summary',
      'get_category_spending',
      'get_cards_and_invoices',
      'get_projection',
    ];
  }
  return [...selected].slice(0, 4);
}

const SIMULATION_INTENT_RE =
  /\b(e se\b|simula\w*|se eu (?:comprar|parcelar|amortizar|abater|gastar|economizar|cortar|reduzir|poupar|ganhar|receber|pagar)|quanto economizo se amortizar|vale a pena amortizar)\b/;

const REMINDER_INTENT_RE =
  /\b(me lembre|me lembra|lembrar de|cri(?:a|ar|e) (um )?lembrete|adicion(?:a|ar|e) (um )?lembrete|anot(?:a|ar|e) (um )?lembrete|novo lembrete|preciso lembrar)\b/;

const ENTRY_NOUN_INTENT_RE =
  /\b((cria|crie|criar|lanca|lance|lancar|registra|registre|registrar|adiciona|adicione|adicionar|anota|anote|anotar|novo|nova)\s+(um |uma )?(lancamento|despesa|receita|gasto|transferencia)|quero\s+(lancar|registrar|adicionar|anotar|criar)\s+(um |uma )?(lancamento|despesa|receita|gasto|transferencia))\b/;

const LAST_ASKED_REMINDER_RE =
  /(o que deseja lembrar|o que lembrar|qual.*titulo.*lembrete|para quando.*lembrete|me diga o que.*lembrar|informe a data no card abaixo|preparei o lembrete.*data)/;

const LAST_ASKED_ENTRY_RE =
  /(do que foi ess[ea]|qual foi o valor|complete no card|qual.*descricao.*lancamento|me diga.*valor.*descricao)/;

export const LAST_ASKED_SIMULATION_RE =
  /(qual (?:e )?o valor|qual valor voce pensa em|quanto voce pensa em|valor total.*valor de cada parcela|se quiser simular parcelado|responder em quantas vezes|qual seria o valor mensal)/;

/** Classifica a mensagem em bloqueio de segurança, fora de escopo, resposta instantânea, atalho determinístico ou LLM. */
export function classifyAssistantInput(
  message: string,
  lastAssistantMessage?: string,
): AssistantClassification {
  const norm = normalizeText(message).replace(/\s+/g, ' ').trim();
  const stripped = norm.replace(/[!?.,;:]+/g, '').trim();

  if (SECURITY_PATTERNS.some((re) => re.test(norm))) {
    return { kind: 'security_blocked', reply: SECURITY_BLOCKED_REPLY };
  }

  const isGreeting =
    /^(oi+|ola+|hey|hello|e ai|opa|fala|salve|bom dia|boa tarde|boa noite)( tudo bem| td bem| como vai| beleza| blz| pessoal| assistente| finapp)?$/.test(
      stripped,
    );
  const isAck =
    /^(obrigad[oa]|valeu|vlw|brigado|brigada|muito obrigad[oa]|perfeito|otimo|top|tudo bem|td bem|como vai|beleza|blz|cancela|cancelar|deixa pra la|esquece)$/.test(
      stripped,
    );
  const isBye = /^(tchau|ate mais|ate logo|falou|flw|ate breve)$/.test(stripped);
  const isHelp = /^(ajuda|help|o que voce faz|como funciona|o que posso perguntar)$/.test(stripped);
  const startsLikeQuestion =
    /^(quanto|quais|qual|como|quando|onde|estou|posso|tenho|por que|porque)\b/.test(stripped);

  // Simulações hipotéticas ("E se eu comprar...", "E se eu parcelar em 10x?", "E se eu amortizar...")
  // têm prioridade sobre criação de lançamento real, mesmo quando falta o valor.
  if (SIMULATION_INTENT_RE.test(norm)) {
    return { kind: 'fast_tool', intent: 'simulate' };
  }

  // Intenções explícitas de ação (sempre têm prioridade sobre continuação multi-turno).
  if (REMINDER_INTENT_RE.test(norm)) {
    return { kind: 'propose_action', actionType: 'reminder' };
  }

  const hasEntryVerb =
    /\b(gastei|paguei|comprei|recebi|transferi|lanca|lance|lancar|registra|registre|registrar|anota|anote|anotar|adiciona|adicione|adicionar|cria|crie|criar)\b/.test(
      norm,
    );
  const isEvaluativeQuestion =
    message.includes('?') &&
    /\b(isso e muito|esta alto|esta caro|e normal|vale a pena|posso|devo|quanto|qual|quais|como)\b/.test(
      norm,
    );
  if (
    !startsLikeQuestion &&
    !isEvaluativeQuestion &&
    ((hasEntryVerb && /\d/.test(norm)) || ENTRY_NOUN_INTENT_RE.test(norm))
  ) {
    return { kind: 'propose_action', actionType: 'entry' };
  }

  // Continuação multi-turno quando o assistente acabou de pedir detalhes de um lembrete ou lançamento.
  if (
    lastAssistantMessage &&
    stripped.length >= 2 &&
    !isGreeting &&
    !isAck &&
    !isBye &&
    !isHelp &&
    !startsLikeQuestion
  ) {
    const lastNorm = normalizeText(lastAssistantMessage);
    if (LAST_ASKED_REMINDER_RE.test(lastNorm)) {
      return { kind: 'propose_action', actionType: 'reminder' };
    }
    if (LAST_ASKED_ENTRY_RE.test(lastNorm)) {
      return { kind: 'propose_action', actionType: 'entry' };
    }
    if (LAST_ASKED_SIMULATION_RE.test(lastNorm)) {
      return { kind: 'fast_tool', intent: 'simulate' };
    }
  }

  const isCookingRecipe =
    /\breceita(s)? de (bolo|pao|torta|pizza|massa|frango|carne|doce|brigadeiro|lasanha|arroz|feijao|sopa|salada|sobremesa)\b/.test(
      norm,
    );
  const hasFinanceKeyword =
    !isCookingRecipe &&
    FINANCE_KEYWORDS.some((kw) =>
      kw === 'receit' ? /\breceita(s)?\b/.test(norm) : norm.includes(kw),
    );
  if (isCookingRecipe || (!hasFinanceKeyword && OFF_TOPIC_PATTERNS.some((re) => re.test(norm)))) {
    return { kind: 'off_topic', reply: OFF_TOPIC_REPLY };
  }

  // Saudações e mensagens curtas respondidas instantaneamente (<5 ms).
  if (!hasFinanceKeyword && isGreeting) {
    return {
      kind: 'instant',
      reply:
        'Olá! Tudo ótimo por aqui. Como posso ajudar com suas finanças hoje?\n\n' +
        'Você pode perguntar sobre **saldo disponível**, **maiores despesas**, **faturas de cartão** ou **previsão de gastos**.',
    };
  }
  if (!hasFinanceKeyword && /^(tudo bem|td bem|como vai|beleza|blz)$/.test(stripped)) {
    return {
      kind: 'instant',
      reply: 'Tudo ótimo! Em que posso ajudar nas suas finanças hoje?',
    };
  }
  if (
    /^(obrigad[oa]|valeu|vlw|brigado|brigada|muito obrigad[oa]|perfeito|otimo|top)$/.test(stripped)
  ) {
    return {
      kind: 'instant',
      reply: 'Por nada! Se precisar consultar mais alguma informação financeira, é só chamar.',
    };
  }
  if (/^(cancela|cancelar|deixa pra la|esquece)$/.test(stripped)) {
    return {
      kind: 'instant',
      reply: 'Tudo bem, cancelei. Se precisar de outra coisa nas suas finanças, é só pedir.',
    };
  }
  if (isBye) {
    return {
      kind: 'instant',
      reply: 'Até mais! Suas finanças estão sempre à mão aqui no FinApp.',
    };
  }
  if (isHelp) {
    return { kind: 'instant', reply: HELP_REPLY };
  }

  // Comparação com mês anterior é um atalho direto mesmo contendo a palavra "passado".
  if (
    /\b(estou gastando mais|gastei mais.*mes passado|comparar.*mes passado|contra.*mes passado|vs mes passado)\b/.test(
      norm,
    )
  ) {
    return { kind: 'fast_tool', intent: 'compare_prev_month' };
  }

  // Atalhos determinísticos para perguntas frequentes (resposta instantânea com dados reais do banco).
  const hasMonthFilter = MONTH_MENTION_RE.test(norm);
  const hasCategoryFilter = SPECIFIC_CATEGORY_RE.test(norm);

  if (!hasMonthFilter && !hasCategoryFilter) {
    if (
      /\b(quanto tenho disponivel|qual (e )?o? meu saldo|saldo atual|quanto tenho nas contas|quanto tenho agora|meu saldo)\b/.test(
        norm,
      )
    ) {
      return { kind: 'fast_tool', intent: 'balance' };
    }
    if (
      /\b(quanto ainda tenho para pagar no cartao|faturas em aberto|quanto devo no cartao|minhas faturas|faturas abertas|total (do|no) cartao)\b/.test(
        norm,
      )
    ) {
      return { kind: 'fast_tool', intent: 'cards' };
    }
    if (
      /\b(quais foram minhas maiores despesas|maiores despesas|maiores gastos|onde gastei mais)\b/.test(
        norm,
      )
    ) {
      return { kind: 'fast_tool', intent: 'top_expenses' };
    }
    if (
      /\b(quanto gastei (este|esse) mes|resumo do mes|como esta meu mes|situacao do mes)\b/.test(
        norm,
      )
    ) {
      return { kind: 'fast_tool', intent: 'month_summary' };
    }
    if (
      /\b(quanto provavelmente terei|saldo no fin(al|im) do mes|previsao dos proximos meses|projecao de saldo|como fica meu saldo)\b/.test(
        norm,
      )
    ) {
      return { kind: 'fast_tool', intent: 'projection' };
    }
    if (
      /\b(quais (sao )?minhas dividas|meus emprestimos|quanto devo em dividas|resumo de dividas|minhas dividas)\b/.test(
        norm,
      )
    ) {
      return { kind: 'fast_tool', intent: 'debts' };
    }
    if (
      /\b(quais despesas aumentaram|despesas que aumentaram|minhas assinaturas|gastos recorrentes|alertas de gasto)\b/.test(
        norm,
      )
    ) {
      return { kind: 'fast_tool', intent: 'insights' };
    }
  }

  return { kind: 'llm', toolNames: selectToolsForMessage(message) };
}

/** Remove vazamentos acidentais de nomes internos de modelo ou ferramentas. */
export function sanitizeAssistantReply(reply: string): string {
  let clean = reply;
  for (const re of INTERNAL_LEAK_PATTERNS) {
    clean = clean.replace(re, 'assistente');
  }
  return clean.trim();
}
