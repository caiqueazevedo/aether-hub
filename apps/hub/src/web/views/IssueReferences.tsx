import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ChatIssue } from '../../shared/types';
import './issue-references.css';

type Actions = {
  readIssue(id: number): Promise<Pick<ChatIssue, 'title' | 'description'>>;
  openIssue(id: number): void;
};
const Issues = createContext<Actions | null>(null);
export function IssueReferenceProvider({ readIssue, openIssue, children }: Actions & { children: ReactNode }) {
  return <Issues.Provider value={{ readIssue, openIssue }}>{children}</Issues.Provider>;
}

// Numeric #123 already has other meanings in existing conversations.
const reference = /(?<![\p{L}\p{N}_#])#ISS-([1-9]\d{0,15})(?![\p{L}\p{N}_])/giu;
function references(text: string) {
  return Array.from(text.matchAll(reference)).filter(match => Number.isSafeInteger(Number(match[1])));
}

function Preview({ anchor, id, tooltip, readIssue, hold, release, close }: Pick<Actions, 'readIssue'> & {
  anchor: HTMLButtonElement; id: number; tooltip: string; hold(): void; release(): void; close(): void;
}) {
  const [issue, setIssue] = useState<Awaited<ReturnType<Actions['readIssue']>> | null>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    readIssue(id).then(value => { if (active) setIssue(value); }, () => { if (active) setIssue(null); });
    return () => { active = false; };
  }, [id, readIssue]);
  useEffect(() => {
    function scroll(e: Event) { if (e.target !== box.current) close(); }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    }
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', close);
    };
  }, [close]);
  const rect = anchor.getBoundingClientRect();
  const above = rect.top > innerHeight - rect.bottom;
  const space = above ? rect.top : innerHeight - rect.bottom;
  const style = {
    left: Math.max(8, Math.min(rect.left, innerWidth - 416)),
    maxHeight: Math.max(48, space - 16),
    ...(above ? { bottom: innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
  };
  return createPortal(<div className="nw-issue-preview" role="tooltip" id={tooltip} ref={box}
    style={style} onMouseEnter={hold} onMouseLeave={release}>
    {issue === undefined ? 'Carregando…' : !issue ? 'Issue indisponível.' : <>
      <strong>{issue.title}</strong>
      {issue.description?.trim().split(/\r?\n\s*\r?\n/).slice(0, 10).map((p, i) => <p key={i}>{p}</p>)}
    </>}
  </div>, anchor.closest('dialog') ?? document.body);
}

function IssueButton({ id, label }: { id: number; label: string }) {
  const actions = useContext(Issues);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const tooltip = useId();
  function hold() { window.clearTimeout(timer.current); }
  useEffect(() => hold, []);
  function close() { hold(); setAnchor(null); }
  function release() {
    hold();
    timer.current = window.setTimeout(close, 200);
  }
  if (!actions) return label;
  return <>
    <button type="button" className="nw-issue-ref" aria-haspopup="dialog" aria-describedby={anchor ? tooltip : undefined}
      onMouseEnter={event => {
        const target = event.currentTarget;
        hold();
        timer.current = window.setTimeout(() => setAnchor(target), 150);
      }}
      onMouseLeave={release} onFocus={event => { hold(); setAnchor(event.currentTarget); }} onBlur={close}
      onClick={() => { close(); actions.openIssue(id); }}>{label}</button>
    {anchor && <Preview anchor={anchor} tooltip={tooltip} id={id} readIssue={actions.readIssue}
      hold={hold} release={release} close={close} />}
  </>;
}

// Divide a checkbox label into non-interactive pieces: opening an issue must never toggle the item.
export function IssueText({ text, htmlFor }: { text: string; htmlFor?: string }) {
  const nodes: ReactNode[] = [];
  function plain(value: string) {
    if (value) nodes.push(htmlFor ? <label key={nodes.length} htmlFor={htmlFor}>{value}</label> : value);
  }
  let start = 0;
  for (const match of references(text)) {
    plain(text.slice(start, match.index));
    nodes.push(<IssueButton key={nodes.length + ':' + match[1]} id={Number(match[1])} label={match[0]} />);
    start = match.index + match[0].length;
  }
  plain(text.slice(start));
  return nodes;
}

// The native textarea cannot contain buttons. Mirror its references below it,
// skipping fenced code (even before the user types the closing fence).
function draftIds(text: string) {
  const ids = new Set<number>();
  let close: RegExp | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (close) {
      if (close.test(line)) close = undefined;
      continue;
    }
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      close = new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$');
      continue;
    }
    const prose = line.replace(/(`+)[^`\n]+\1|\[[^\]\n]+\]\([^\s()]+(?:\([^\s()]*\)[^\s()]*)?\)/g, ' ');
    for (const match of references(prose)) ids.add(Number(match[1]));
  }
  return ids;
}

export function IssueDraftReferences({ text }: { text: string }) {
  const actions = useContext(Issues);
  if (!actions || !text.includes('#')) return null;
  const ids = draftIds(text);
  return ids.size ? <div className="nw-issue-draft nw-note">Issues:
    {Array.from(ids, id => <IssueButton key={id} id={id} label={'#ISS-' + id} />)}
  </div> : null;
}
