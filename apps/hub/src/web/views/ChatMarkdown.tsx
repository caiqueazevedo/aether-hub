import { IssueText } from './IssueReferences';
import { Bold, Code, Eye } from 'lucide-react';
import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { splitMentions } from '../lib/chat';
import './chat-markdown.css';

// A deliberately small chat dialect. Never interpret HTML or fetch remote images.
function destination(raw: string) {
  if (!/^https?:\/\//i.test(raw) || /[\s\\]/.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return url.href;
  } catch {
    // Malformed links stay readable as plain text.
  }
}

function inline(text: string, mentions: string[], depth = 0, links = true): ReactNode[] {
  const nodes: ReactNode[] = [];
  function plain(value: string) {
    if (!value) return;
    for (const part of splitMentions(value, mentions)) {
      nodes.push(part.kind === 'mention'
        ? <span key={nodes.length} className="rounded bg-acc-faint px-1 font-semibold text-acc-strong">@{part.slug}</span>
        : links && part.text.includes('#') ? <IssueText key={nodes.length} text={part.text} /> : part.text);
    }
  }
  if (depth >= 4) {
    plain(text);
    return nodes;
  }

  const tokens = /\\([\\`*_~[\]])|(`+)([^`\n]+)\2|(!?)\[([^\]\n]+)\]\(([^\s()]+(?:\([^\s()]*\)[^\s()]*)?)\)|(\*\*|__|~~|\*|_)(?=\S)(.+?)(?<!\s)\7/g;
  let start = 0;
  for (const match of text.matchAll(tokens)) {
    const [raw, escaped, ticks, code, image, label, target, marker, body] = match;
    plain(text.slice(start, match.index));
    start = match.index + raw.length;
    const key = nodes.length;
    if (escaped) nodes.push(escaped);
    else if (ticks) nodes.push(<code key={key}>{code}</code>);
    else if (target) {
      const href = links && !image && destination(target);
      if (href) nodes.push(<a key={key} href={href} target="_blank" rel="noopener noreferrer">{inline(label, mentions, depth + 1, false)}</a>);
      else plain(raw);
    } else if (marker.startsWith('_') && (/\w/.test(text[match.index - 1] ?? '') || /\w/.test(text[start] ?? ''))) {
      plain(raw); // Preserve identifiers such as chat_room_agents.
    } else {
      const Tag = marker === '~~' ? 'del' : marker.length === 2 ? 'strong' : 'em';
      nodes.push(<Tag key={key}>{inline(body, mentions, depth + 1, links)}</Tag>);
    }
  }
  plain(text.slice(start));
  return nodes;
}

const listItem = /^ {0,3}([-+*]|\d{1,9}[.)])\s+(.+)/;
const fence = /^ {0,3}(`{3,}|~{3,})[^\n]*$/;
const heading = /^ {0,3}#{1,6}\s+(.+)/;
const quote = /^ {0,3}> ?/;
const ordered = (token: string) => /^\d/.test(token);

export const ChatMarkdown = memo(function ChatMarkdown({ text, mentions = [] }: { text: string; mentions?: string[] }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const key = i;
    const line = lines[i++];
    if (!line.trim()) continue;
    const opening = line.match(fence);
    const title = line.match(heading);
    const first = line.match(listItem);
    if (opening) {
      const start = i;
      const close = new RegExp('^ {0,3}' + opening[1][0] + '{' + opening[1].length + ',}\\s*$');
      while (i < lines.length && !close.test(lines[i])) i++;
      blocks.push(<pre key={key} tabIndex={0} aria-label="Bloco de código"><code>{lines.slice(start, i).join('\n')}</code></pre>);
      i++;
    } else if (title) {
      blocks.push(<p key={key} className="nw-md-title"><strong>{inline(title[1], mentions)}</strong></p>);
    } else if (first) {
      const numbered = ordered(first[1]);
      const items = [first[2]];
      while (i < lines.length) {
        const item = lines[i].match(listItem);
        if (!item || ordered(item[1]) !== numbered) break;
        items.push(item[2]);
        i++;
      }
      const children = items.map((item, n) => <li key={n}>{inline(item, mentions)}</li>);
      blocks.push(numbered ? <ol key={key} start={parseInt(first[1], 10)}>{children}</ol> : <ul key={key}>{children}</ul>);
    } else if (quote.test(line)) {
      while (i < lines.length && quote.test(lines[i])) i++;
      blocks.push(<blockquote key={key}>{inline(lines.slice(key, i).map((s) => s.replace(quote, '')).join('\n'), mentions)}</blockquote>);
    } else {
      while (i < lines.length && lines[i].trim() && ![fence, listItem, quote, heading].some((pattern) => pattern.test(lines[i]))) i++;
      blocks.push(<p key={key}>{inline(lines.slice(key, i).join('\n'), mentions)}</p>);
    }
  }
  return <div className="nw-md">{blocks}</div>;
});

interface MarkdownToolsProps {
  value: string;
  onChange(value: string): void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  children?: ReactNode;
}

export function ChatMarkdownTools({ value, onChange, inputRef, children }: MarkdownToolsProps) {
  const [preview, setPreview] = useState(false);
  const [warning, setWarning] = useState('');
  const previewId = useId();
  const selection = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    if (selection.current && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.setSelectionRange(...selection.current);
      selection.current = null;
    }
    setWarning('');
  }, [value, inputRef]);

  function format(code: boolean) {
    const field = inputRef.current;
    if (!field) return;
    const { selectionStart: start, selectionEnd: end } = field;
    const content = value.slice(start, end) || (code ? 'código' : 'negrito');
    const multiline = code && (content.includes('\n') || content.includes('`'));
    const ticks = '`'.repeat(Math.max(3, ...(content.match(/`+/g) ?? []).map((s) => s.length + 1)));
    const mark = code ? '`' : '**';
    const left = multiline ? (start && value[start - 1] !== '\n' ? '\n' : '') + ticks + '\n' : mark;
    const right = multiline ? '\n' + ticks + (end < value.length && value[end] !== '\n' ? '\n' : '') : mark;
    const next = value.slice(0, start) + left + content + right + value.slice(end);
    if (next.length > (field.maxLength > 0 ? field.maxLength : 8000)) {
      setWarning('A formatação ultrapassa o limite da mensagem.');
      return;
    }
    selection.current = [start + left.length, start + left.length + content.length];
    onChange(next);
  }

  return (
    <>
      <button type="button" aria-label="Inserir negrito" title="Negrito" className="nw-control nw-icon" onClick={() => format(false)}>
        <Bold className="size-4" aria-hidden />
      </button>
      <button type="button" aria-label="Inserir código" title="Código" className="nw-control nw-icon" onClick={() => format(true)}>
        <Code className="size-4" aria-hidden />
      </button>
      <button type="button" className="nw-control" aria-expanded={preview} aria-controls={previewId} onClick={() => setPreview(!preview)}>
        <Eye className="size-4" aria-hidden /> Prévia
      </button>
      {children}
      {warning && <span className="nw-warning" role="alert">{warning}</span>}
      <div id={previewId} className="nw-md-preview" hidden={!preview} role="region" aria-label="Prévia da mensagem">
        {preview && (value.trim() ? <ChatMarkdown text={value} /> : <span className="nw-note">A prévia aparece aqui.</span>)}
      </div>
    </>
  );
}
