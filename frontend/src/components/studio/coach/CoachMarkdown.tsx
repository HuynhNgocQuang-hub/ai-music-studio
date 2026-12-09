import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function normalizeInlineNumericTex(text: string): string {
  return text.replace(/(?<!\$)\$([+-]?\d+(?:\.\d+)?)\$(?!\$)/g, '$1');
}

function findClosingBoldSpan(
  text: string,
  fromIdx: number
): { innerEnd: number; nextIdx: number } | null {
  let j = fromIdx;
  let openItalic = false;
  while (j < text.length) {
    if (text[j] === '`') {
      const codeEnd = text.indexOf('`', j + 1);
      if (codeEnd !== -1) {
        j = codeEnd + 1;
        continue;
      }
    }
    if (text.startsWith('**', j)) {
      if (text[j + 2] === '*' && text[j + 3] !== '*' && openItalic && j > fromIdx) {
        return { innerEnd: j + 1, nextIdx: j + 3 };
      }
      if (j > fromIdx) {
        return { innerEnd: j, nextIdx: j + 2 };
      }
    }
    if (text[j] === '*') {
      if (!openItalic) {
        if (text[j + 1] !== ' ') openItalic = true;
      } else {
        openItalic = false;
      }
    }
    j++;
  }
  return null;
}

function findClosingItalicSpan(
  text: string,
  fromIdx: number
): { innerEnd: number; nextIdx: number } | null {
  let j = fromIdx;
  let openBold = false;
  while (j < text.length) {
    if (text[j] === '`') {
      const codeEnd = text.indexOf('`', j + 1);
      if (codeEnd !== -1) {
        j = codeEnd + 1;
        continue;
      }
    }
    if (text.startsWith('**', j)) {
      if (text[j + 2] === '*' && text[j + 3] !== '*' && openBold && j > fromIdx) {
        return { innerEnd: j + 2, nextIdx: j + 3 };
      }
      openBold = !openBold;
      j += 2;
      continue;
    }
    if (text[j] === '*' && j > fromIdx) {
      return { innerEnd: j, nextIdx: j + 1 };
    }
    j++;
  }
  return null;
}

function renderInlineMarkdown(text: string, depth = 0): React.ReactNode[] {
  if (depth >= 3) {
    return [normalizeInlineNumericTex(text)];
  }
  const parts: React.ReactNode[] = [];
  let plainStart = 0;
  let i = 0;
  let keyIdx = 0;

  const flushPlain = (endIdx: number) => {
    if (endIdx > plainStart) {
      parts.push(normalizeInlineNumericTex(text.slice(plainStart, endIdx)));
    }
  };

  while (i < text.length) {
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1 && end > i + 1) {
        flushPlain(i);
        parts.push(
          <code
            key={keyIdx++}
            className="rounded bg-black/45 px-1 py-0.5 font-mono text-[11px] text-amber-200"
          >
            {text.slice(i + 1, end)}
          </code>
        );
        i = end + 1;
        plainStart = i;
        continue;
      }
    }

    if (text.startsWith('***', i) && text[i + 3] !== '*') {
      const end = text.indexOf('***', i + 3);
      if (end !== -1 && end > i + 3) {
        const inner = text.slice(i + 3, end);
        flushPlain(i);
        parts.push(
          <strong key={keyIdx++} className="font-semibold text-white">
            <em className="italic text-sky-200">{renderInlineMarkdown(inner, depth + 1)}</em>
          </strong>
        );
        i = end + 3;
        plainStart = i;
        continue;
      }
    }

    if (text.startsWith('**', i)) {
      const match = findClosingBoldSpan(text, i + 2);
      if (match) {
        const inner = text.slice(i + 2, match.innerEnd);
        flushPlain(i);
        parts.push(
          <strong key={keyIdx++} className="font-semibold text-white">
            {renderInlineMarkdown(inner, depth + 1)}
          </strong>
        );
        i = match.nextIdx;
        plainStart = i;
        continue;
      }
    }

    if (text[i] === '*' && !text.startsWith('**', i) && text[i + 1] !== ' ') {
      const match = findClosingItalicSpan(text, i + 1);
      if (match) {
        const inner = text.slice(i + 1, match.innerEnd);
        flushPlain(i);
        parts.push(
          <em key={keyIdx++} className="italic text-sky-200">
            {renderInlineMarkdown(inner, depth + 1)}
          </em>
        );
        i = match.nextIdx;
        plainStart = i;
        continue;
      }
    }

    i++;
  }

  flushPlain(text.length);
  return parts;
}

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-white/10 bg-[#0b0d12]">
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.03] px-2.5 py-1 text-[10px] text-slate-300">
        <span className="font-mono uppercase">Snippet</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label="Sao chép đoạn mã"
          className="inline-flex min-h-[24px] items-center gap-1 rounded px-1.5 text-[10px] text-slate-300 hover:bg-white/10 hover:text-white"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Đã copy' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-amber-100">
        {code}
      </pre>
    </div>
  );
}

export default function CoachMarkdown({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      idx++;
      while (idx < lines.length && !lines[idx].trim().startsWith('```')) {
        codeLines.push(lines[idx]);
        idx++;
      }
      nodes.push(<CodeBlock key={`cb-${idx}`} code={codeLines.join('\n')} />);
      idx++;
      continue;
    }

    if (!trimmed) {
      idx++;
      continue;
    }

    if (trimmed.startsWith('### ') || trimmed.startsWith('## ') || trimmed.startsWith('# ')) {
      const headingText = trimmed.replace(/^#{1,3}\s+/, '');
      nodes.push(
        <h4
          key={`h-${idx}`}
          className="mt-1.5 border-b border-white/[0.08] pb-1 font-display text-[12px] font-bold text-amber-300 first:mt-0"
        >
          {renderInlineMarkdown(headingText)}
        </h4>
      );
      idx++;
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (idx < lines.length && /^[-*•]\s+/.test(lines[idx].trim())) {
        items.push(lines[idx].trim().replace(/^[-*•]\s+/, ''));
        idx++;
      }
      nodes.push(
        <ul key={`ul-${idx}`} className="my-1 space-y-1 pl-3.5 text-[12px] leading-relaxed text-slate-200">
          {items.map((item, itemIdx) => (
            <li key={itemIdx} className="list-disc marker:text-amber-400">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (idx < lines.length && /^\d+\.\s+/.test(lines[idx].trim())) {
        items.push(lines[idx].trim().replace(/^\d+\.\s+/, ''));
        idx++;
      }
      nodes.push(
        <ol key={`ol-${idx}`} className="my-1 space-y-1 pl-4 text-[12px] leading-relaxed text-slate-200">
          {items.map((item, itemIdx) => (
            <li key={itemIdx} className="list-decimal marker:font-semibold marker:text-sky-300">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    nodes.push(
      <p key={`p-${idx}`} className="my-1 whitespace-pre-wrap text-[12px] leading-relaxed text-slate-200 first:mt-0">
        {renderInlineMarkdown(line)}
      </p>
    );
    idx++;
  }

  return <div className="space-y-0.5">{nodes}</div>;
}
