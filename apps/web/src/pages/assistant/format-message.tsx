import { Fragment, type ReactNode } from 'react';

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else {
      parts.push(token);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

/**
 * Renderizador Markdown simples e seguro (sem `dangerouslySetInnerHTML`) para mensagens do assistente.
 * Suporta parágrafos, subtítulos (`###`), listas com marcadores (`-`/`*`/`•`), listas numeradas,
 * **negrito**, *itálico* e `código`.
 */
export function FormattedMessage({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const raw = lines[i] ?? '';
    const line = raw.trim();

    if (!line) {
      i++;
      continue;
    }

    // Subtítulo (### ou ##)
    const headingMatch = /^#{1,3}\s+(.+)$/.exec(line);
    if (headingMatch?.[1]) {
      blocks.push(
        <h4 key={key++} className="chat-md__heading">
          {renderInline(headingMatch[1])}
        </h4>,
      );
      i++;
      continue;
    }

    // Lista com marcadores (-, *, •)
    if (/^[-*•]\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length) {
        const current = (lines[i] ?? '').trim();
        const m = /^[-*•]\s+(.+)$/.exec(current);
        if (!m?.[1]) break;
        items.push(<li key={items.length}>{renderInline(m[1])}</li>);
        i++;
      }
      blocks.push(
        <ul key={key++} className="chat-md__list">
          {items}
        </ul>,
      );
      continue;
    }

    // Lista numerada (1. ...)
    if (/^\d+\.\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length) {
        const current = (lines[i] ?? '').trim();
        const m = /^\d+\.\s+(.+)$/.exec(current);
        if (!m?.[1]) break;
        items.push(<li key={items.length}>{renderInline(m[1])}</li>);
        i++;
      }
      blocks.push(
        <ol key={key++} className="chat-md__list chat-md__list--ordered">
          {items}
        </ol>,
      );
      continue;
    }

    // Parágrafo (agrupa linhas consecutivas que não iniciam novo bloco)
    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const current = (lines[i] ?? '').trim();
      if (
        !current ||
        /^#{1,3}\s+/.test(current) ||
        /^[-*•]\s+/.test(current) ||
        /^\d+\.\s+/.test(current)
      ) {
        break;
      }
      paragraphLines.push(current);
      i++;
    }
    blocks.push(
      <p key={key++} className="chat-md__p">
        {paragraphLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="chat-md">{blocks}</div>;
}
