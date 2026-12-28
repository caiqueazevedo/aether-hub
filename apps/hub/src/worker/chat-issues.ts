import { z } from 'zod';
import { CHAT_ISSUE_PRIORITIES, CHAT_ISSUE_TYPES, type ChatIssue, type ChatIssueAttachment, type ChatIssuePriority, type ChatIssueType } from '../shared/types';
import { RoomId } from './chat-rooms';

const MAX_FILES = 10;
const MAX_BYTES = 25 * 1024 * 1024;
const DEFAULT_TYPE = 'application/octet-stream';
export const IssueNumber = z.coerce.number().int().positive();
export const IssueProject = z.string().trim().min(1).max(180);
export const NewChatIssue = z.object({
  roomId: RoomId.optional(),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(16_000).default(''),
  priority: z.enum(CHAT_ISSUE_PRIORITIES).default('normal'),
  type: z.enum(CHAT_ISSUE_TYPES).default('task'),
  assignee: z.string().trim().min(1).max(120).nullable().default(null),
  projectId: IssueProject.nullable().default(null),
  dueAt: z.number().int().min(0).max(253402300799999).nullable().default(null),
});

interface IssueRow {
  id: number;
  room_id: string | null;
  title: string;
  description: string;
  priority: ChatIssuePriority;
  type: ChatIssueType;
  status: Exclude<ChatIssue['status'], 'blocked'>;
  blocking_decisions?: number;
  assignee: string | null;
  project_id: string | null;
  project_name: string | null;
  author_kind: ChatIssue['author']['kind'];
  author_name: string;
  due_at: number | null;
  created_at: number;
  updated_at: number;
}
interface FileRow {
  id: string;
  name: string;
  bytes: number;
  content_type: string;
  created_at: number;
}
type IssueActor = ChatIssue['author'];
type ProjectOption = { id: string; name: string };

const toFile = (row: FileRow): ChatIssueAttachment => ({
  id: row.id, name: row.name, size: row.bytes, contentType: row.content_type, createdAt: row.created_at,
});

function toIssue(row: IssueRow, attachments: ChatIssueAttachment[]): ChatIssue {
  return {
    id: row.id, ...(row.room_id ? { roomId: row.room_id } : {}), title: row.title, description: row.description,
    priority: row.priority, type: row.type, status: row.blocking_decisions ? 'blocked' : row.status, assignee: row.assignee,
    ...(row.blocking_decisions ? { blockingDecisions: row.blocking_decisions } : {}),
    project: row.project_id ? { id: row.project_id, name: row.project_name ?? row.project_id } : null,
    author: { kind: row.author_kind, name: row.author_name },
    dueAt: row.due_at, createdAt: row.created_at, updatedAt: row.updated_at, attachments,
  };
}

export async function listIssueProjects(db: D1Database): Promise<ProjectOption[]> {
  const { results } = await db.prepare('SELECT id, name FROM portfolio_apps ORDER BY name COLLATE NOCASE, id').all<ProjectOption>();
  return results;
}

/** The caller authenticates the supplied chat before looking up any scoped issue. */
async function issueRow(db: D1Database, id: number, roomId?: string) {
  return db.prepare(`SELECT i.*, (SELECT COUNT(*) FROM chat_decisions d WHERE d.issue_id = i.id AND d.answered_at IS NULL) AS blocking_decisions
    FROM chat_issues i WHERE i.id = ? AND (i.room_id IS NULL OR i.room_id = ?)`).bind(id, roomId ?? null).first<IssueRow>();
}

export async function findIssue(db: D1Database, id: number, roomId?: string): Promise<ChatIssue | null> {
  const row = await issueRow(db, id, roomId);
  if (!row) return null;
  const files = await db.prepare('SELECT * FROM chat_issue_files WHERE issue_id = ? ORDER BY created_at, id').bind(id).all<FileRow>();
  return toIssue(row, files.results.map(toFile));
}

export async function createIssue(db: D1Database, actor: IssueActor, input: z.infer<typeof NewChatIssue>, now = Date.now()): Promise<ChatIssue | null> {
  const project = input.projectId ? await db.prepare('SELECT id, name FROM portfolio_apps WHERE id = ?').bind(input.projectId).first<ProjectOption>() : null;
  if (input.projectId && !project) return null;
  const row = await db.prepare(
    `INSERT INTO chat_issues
     (room_id, title, description, priority, type, assignee, project_id, project_name, author_kind, author_name, due_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  ).bind(input.roomId ?? null, input.title, input.description, input.priority, input.type,
    input.assignee, project?.id ?? null, project?.name ?? null, actor.kind, actor.name, input.dueAt, now, now).first<IssueRow>();
  return row && toIssue(row, []);
}

const keyFor = (id: number, file: string) => `issue/${id}/${file}`;

function fileName(raw: string) {
  const last = raw.split(/[\\/]/).at(-1)?.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 140);
  return last && last !== '.' && last !== '..' ? last : 'arquivo';
}

async function safeType(file: File) {
  const bytes = new Uint8Array(await file.slice(0, 40).arrayBuffer());
  const byte = (...b: number[]) => b.every((n, i) => bytes[i] === n);
  const text = (offset: number, value: string) => [...value].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  if (file.type === 'image/png' && byte(137, 80, 78, 71, 13, 10, 26, 10)) return file.type;
  if (file.type === 'image/jpeg' && byte(255, 216, 255)) return file.type;
  if (file.type === 'image/gif' && (text(0, 'GIF89a') || text(0, 'GIF87a'))) return file.type;
  if (file.type === 'image/webp' && text(0, 'RIFF') && text(8, 'WEBP')) return file.type;
  if (file.type === 'image/avif' && text(4, 'ftyp') && (text(8, 'avif') || text(8, 'avis'))) return file.type;
  return DEFAULT_TYPE;
}

type UploadError = { error: string; status: 400 | 404 | 409 | 413 };
export async function addIssueFile(db: D1Database, bucket: R2Bucket, request: Request, id: number, roomId?: string): Promise<{ attachment: ChatIssueAttachment } | UploadError> {
  if (!await issueRow(db, id, roomId)) return { error: 'Issue não encontrada', status: 404 };
  const size = Number(request.headers.get('content-length') ?? 0);
  if (size > MAX_BYTES + 64 * 1024) return { error: 'O limite por arquivo é 25 MB', status: 413 };
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string' || file.size <= 0) return { error: 'Selecione um arquivo válido', status: 400 };
  if (file.size > MAX_BYTES) return { error: 'O limite por arquivo é 25 MB', status: 413 };
  const count = await db.prepare('SELECT COUNT(*) AS n FROM chat_issue_files WHERE issue_id = ?').bind(id).first<number>('n');
  if ((count ?? 0) >= MAX_FILES) return { error: 'Cada issue aceita até 10 anexos', status: 409 };
  const attachmentId = crypto.randomUUID();
  const key = keyFor(id, attachmentId);
  const type = await safeType(file);
  const at = Date.now();
  await bucket.put(key, file.stream(), { httpMetadata: { contentType: type } });
  let row: FileRow | null;
  try {
    const [fileResult] = await db.batch<FileRow>([
      db.prepare(
        `INSERT INTO chat_issue_files (id, issue_id, name, bytes, content_type, created_at)
         SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM chat_issue_files WHERE issue_id = ?) < ? RETURNING *`,
      ).bind(attachmentId, id, fileName(file.name), file.size, type, at, id, MAX_FILES),
      db.prepare('UPDATE chat_issues SET updated_at = MAX(updated_at, ?) WHERE id = ? AND EXISTS (SELECT 1 FROM chat_issue_files WHERE id = ?)')
        .bind(at, id, attachmentId),
    ]);
    row = fileResult.results[0] ?? null;
  } catch (error) {
    // An ambiguous database/network failure must not delete a file whose insert already committed.
    try {
      if (!await db.prepare('SELECT 1 FROM chat_issue_files WHERE id = ?').bind(attachmentId).first()) await bucket.delete(key);
    } catch { /* best-effort orphan cleanup */ }
    throw error;
  }
  if (!row) {
    await bucket.delete(key);
    return { error: 'Cada issue aceita até 10 anexos', status: 409 };
  }
  return { attachment: toFile(row) };
}

export async function serveIssueFile(db: D1Database, bucket: R2Bucket, id: number, fileId: string, roomId?: string, download = false): Promise<Response> {
  if (!await issueRow(db, id, roomId) || !z.string().uuid().safeParse(fileId).success) return new Response('Arquivo não encontrado', { status: 404 });
  const file = await db.prepare('SELECT * FROM chat_issue_files WHERE issue_id = ? AND id = ?').bind(id, fileId).first<FileRow>();
  const object = file && await bucket.get(keyFor(id, fileId));
  if (!file || !object) return new Response('Arquivo não encontrado', { status: 404 });
  const inline = !download && file.content_type.startsWith('image/');
  const utf8Name = encodeURIComponent(new TextDecoder().decode(new TextEncoder().encode(file.name))).replace(/['()*]/g, (s) => '%' + s.charCodeAt(0).toString(16));
  return new Response(object.body, { headers: {
    'Content-Type': inline ? file.content_type : DEFAULT_TYPE,
    'Content-Length': String(object.size),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="arquivo"; filename*=UTF-8''${utf8Name}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  } });
}
