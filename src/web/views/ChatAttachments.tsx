import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import type { ChatAttachment } from '../../shared/types';
import { CHAT_TEXT_BYTES } from '../../shared/chat-documents';
import { fileUrl, formatBytes, kindLabel } from '../lib/chat';
import { Sheet } from './WorkspaceParts';

export function ChatAttachments({ list, roomId, onOpen }: {
  list: ChatAttachment[];
  roomId?: string;
  onOpen(file: ChatAttachment, trigger: HTMLButtonElement): void;
}) {
  if (!list?.length) return null;
  return <ul className="nw-media" aria-label="Anexos">
    {list.map(file => <li key={file.key} className={`nw-media-${file.kind}`}>
      {file.kind === 'video' && <video src={fileUrl(file, roomId)} controls preload="none" aria-label={`Vídeo ${file.name}`} />}
      {file.kind === 'audio' && <audio src={fileUrl(file, roomId)} controls preload="none" aria-label={`Áudio ${file.name}`} />}
      <button type="button" className={file.kind === 'image' ? 'nw-attachment-image' : 'nw-control nw-attachment-trigger'}
        aria-label={`Abrir ${kindLabel(file.kind).toLowerCase()} ${file.name}`} aria-haspopup="dialog"
        onClick={event => onOpen(file, event.currentTarget)}>
        {file.kind === 'image' ? <img src={fileUrl(file, roomId)} alt={file.name} loading="lazy" />
          : <><FileText className="size-4" aria-hidden /><span>{file.name} · {formatBytes(file.size)}</span></>}
      </button>
    </li>)}
  </ul>;
}

export function ChatAttachmentDialog({ file, roomId, onClose }: { file: ChatAttachment; roomId?: string; onClose(): void }) {
  const url = fileUrl(file, roomId);
  const [error, setError] = useState(false);
  const [text, setText] = useState<string>();
  const readable = file.kind === 'file' && file.type === 'text/plain' && file.size <= CHAT_TEXT_BYTES;
  useEffect(() => {
    if (!readable) return;
    const request = new AbortController();
    void fetch(url, { signal: request.signal, credentials: 'same-origin' }).then(async response => {
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== 'text/plain') throw new Error('Anexo indisponível');
      const contents = await response.text();
      if (!request.signal.aborted) setText(contents);
    }).catch(() => { if (!request.signal.aborted) setError(true); });
    return () => request.abort();
  }, [url, readable]);
  return <Sheet title="Visualizar anexo" onClose={onClose} variant="attachment">
    <div className="nw-attachment-body">
      <p className="nw-note">{file.name} · {formatBytes(file.size)}</p>
      {error ? <p role="alert" className="text-err">Não foi possível carregar a prévia.</p> :
        file.kind === 'image' ? <img src={url} alt={file.name} onError={() => setError(true)} /> :
        file.kind === 'video' ? <video src={url} controls preload="metadata" aria-label={file.name} onError={() => setError(true)} /> :
        file.kind === 'audio' ? <audio src={url} controls preload="metadata" aria-label={file.name} onError={() => setError(true)} /> :
        readable ? (text === undefined ? <p role="status">Carregando arquivo…</p> : <pre>{text}</pre>) :
          <p className="nw-note">Este arquivo pode ser baixado. Não há prévia para o formato ou tamanho.</p>}
      <a href={url} download={file.name} className="nw-control"><Download className="size-4" aria-hidden /> Baixar anexo</a>
    </div>
  </Sheet>;
}
