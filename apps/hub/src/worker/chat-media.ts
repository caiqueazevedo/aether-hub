import type { ChatAttachment, ChatMediaKind } from '../shared/types';
import { chatDocumentType } from '../shared/chat-documents';
import { extensionOf } from './designs';

// Images, videos and audio sent in the chat. They share the design bucket,
// under their own prefix: chat/<uuid>/<name>. Documents are downloads,
// with a plain-text preview for selected formats; HTML and SVG are excluded.

export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
export const CHAT_PREFIX = 'chat/';

const BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
};

const TYPES = new Set([...Object.values(BY_EXTENSION), 'audio/webm', 'video/ogg', 'audio/x-m4a', 'audio/x-wav', 'audio/wave']);

const NORMAL: Record<string, string> = { 'audio/x-m4a': 'audio/mp4', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav' };

export function kindOf(type: string): ChatMediaKind | null {
  if (type === 'text/plain' || type === 'application/octet-stream') return 'file';
  const kind = type.split('/')[0];
  return kind === 'image' || kind === 'video' || kind === 'audio' ? kind : null;
}

/** The media type a file is kept as, or null when the chat does not take it. A browser's own type wins when it is one we play. */
export function mediaType(name: string, declared: string): string | null {
  const document = chatDocumentType(name);
  if (document) return document;
  const base = declared.split(';')[0].trim().toLowerCase();
  if (TYPES.has(base)) return NORMAL[base] ?? base;
  return BY_EXTENSION[extensionOf(name)] ?? null;
}

/** A file name safe for a storage key and a download: no folders, no odd characters, not too long. */
export function safeName(raw: string, type: string): string {
  const base = (raw.split(/[\\/]/).pop() ?? '').normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '-').replace(/^[.-]+/, '');
  const trimmed = base.slice(-80);
  if (trimmed && extensionOf(trimmed)) return trimmed;
  const ext = Object.entries(BY_EXTENSION).find(([, t]) => t === type)?.[0] ?? (type === 'audio/webm' ? 'webm' : 'bin');
  return `${trimmed || kindOf(type) || 'arquivo'}.${ext}`;
}

export const isChatKey = (key: string) => /^chat\/[a-f0-9-]{36}\/[\w.\- ]{1,90}$/.test(key);

export type MediaPlan = { ok: true; attachment: ChatAttachment } | { ok: false; status: 400 | 413 | 415; error: string };

export function planMedia(name: string, declared: string, size: number, id: string): MediaPlan {
  const type = mediaType(name, declared);
  if (!type) return { ok: false, status: 415, error: 'Tipo de anexo não aceito. Envie mídia, texto, PDF ou um documento de escritório compatível.' };
  if (size <= 0) return { ok: false, status: 400, error: 'Arquivo vazio' };
  if (size > MAX_MEDIA_BYTES) return { ok: false, status: 413, error: `O arquivo passa de ${MAX_MEDIA_BYTES / 1024 / 1024} MB` };
  const fileName = safeName(name, type);
  return { ok: true, attachment: { key: `${CHAT_PREFIX}${id}/${fileName}`, name: fileName, type, size, kind: kindOf(type)! } };
}

/** Stores one file and returns what a message needs to show it. */
export async function storeMedia(bucket: R2Bucket, name: string, declared: string, body: ReadableStream | ArrayBuffer | Uint8Array, size: number, roomId?: string): Promise<MediaPlan> {
  const plan = planMedia(name, declared, size, crypto.randomUUID());
  if (!plan.ok) return plan;
  await bucket.put(plan.attachment.key, body, { httpMetadata: { contentType: plan.attachment.type }, ...(roomId ? { customMetadata: { roomId } } : {}) });
  return plan;
}

/** The upload request: one file in the multipart field "file". */
export async function storeUpload(bucket: R2Bucket, req: Request, roomId?: string): Promise<MediaPlan> {
  const declared = Number(req.headers.get('Content-Length') ?? 0);
  if (declared > MAX_MEDIA_BYTES + 64 * 1024) return { ok: false, status: 413, error: `O arquivo passa de ${MAX_MEDIA_BYTES / 1024 / 1024} MB` };
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string') return { ok: false, status: 400, error: 'Envie o arquivo no campo "file" (multipart/form-data)' };
  return storeMedia(bucket, file.name, file.type, file.stream(), file.size, roomId);
}

/**
 * The attachments of a new message, read back from storage rather than taken
 * from the body: a sender can only point at files that were really uploaded.
 */
export async function resolveAttachments(bucket: R2Bucket, keys: string[], roomId?: string): Promise<ChatAttachment[] | { error: string }> {
  const out: ChatAttachment[] = [];
  for (const key of [...new Set(keys)]) {
    if (!isChatKey(key)) return { error: `Anexo invalido: ${key}` };
    const head = await bucket.head(key);
    const type = head?.httpMetadata?.contentType ?? '';
    const kind = kindOf(type);
    if (!head || !kind || head.customMetadata?.roomId !== roomId) return { error: `Anexo nao encontrado: ${key}` };
    out.push({ key, name: key.slice(key.lastIndexOf('/') + 1), type, size: head.size, kind });
  }
  return out;
}

/** `bytes=a-b`, `bytes=a-` or `bytes=-n`, one range only; anything else reads the whole file. */
export function parseRange(header: string | null, size: number): { offset: number; length: number } | 'invalid' | null {
  const m = header && /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    const n = Number(m[2]);
    if (!n) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start >= size || end < start) return 'invalid';
  return { offset: start, length: end - start + 1 };
}

/** Serves a chat file with range support, so video and audio can seek (Safari needs it to play at all). */
export async function serveMedia(bucket: R2Bucket, key: string, rangeHeader: string | null, roomId?: string): Promise<Response> {
  if (!isChatKey(key)) return Response.json({ error: 'Arquivo nao encontrado' }, { status: 404 });
  const head = await bucket.head(key);
  if (!head || head.customMetadata?.roomId !== roomId) return Response.json({ error: 'Arquivo nao encontrado' }, { status: 404 });
  const type = head.httpMetadata?.contentType ?? 'application/octet-stream';
  const disposition = kindOf(type) === 'file' ? 'attachment' : 'inline';
  const headers = new Headers({
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    // The key carries a fresh uuid, so the file never changes under it.
    'Cache-Control': roomId ? 'private, no-store' : 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': `${disposition}; filename="${key.slice(key.lastIndexOf('/') + 1)}"`,
  });
  const range = parseRange(rangeHeader, head.size);
  if (range === 'invalid') {
    headers.set('Content-Range', `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }
  const object = await bucket.get(key, range ? { range } : undefined);
  if (!object) return Response.json({ error: 'Arquivo nao encontrado' }, { status: 404 });
  if (range) {
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
    headers.set('Content-Length', String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(head.size));
  return new Response(object.body, { headers });
}
