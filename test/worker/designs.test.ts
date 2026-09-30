import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogRequest, BoardTask, DesignUpload } from '../../src/shared/types';
import { cleanPath, MAX_FILES, planUpload, stripCommonRoot } from '../../src/worker/designs';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, seedAgent } from './helpers';

let jwt: string;
beforeEach(async () => {
  await mockAccessJwks();
  jwt = await mintAccessJwt();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const owner = (method: string, path: string, body?: unknown) =>
  call(path, { method, headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

/** What the form sends: the files, and for a picked folder their paths inside it. */
async function upload(files: { name: string; body?: string; path?: string }[]) {
  const form = new FormData();
  for (const f of files) {
    form.append('files', new File([f.body ?? 'x'], f.name));
    form.append('paths', f.path ?? '');
  }
  const res = await call('/api/designs', { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': jwt }, body: form });
  return { res, body: (await res.json()) as DesignUpload & { error?: string } };
}

async function seedTeamAgent() {
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO segments (id, slug, name, created_at, updated_at) VALUES ('seg-team', 'aetherius', 'Aetherius', ?, ?) ON CONFLICT DO NOTHING`)
    .bind(now, now)
    .run();
  const agent = await seedAgent();
  await env.DB.prepare(`UPDATE agents SET segment_id = (SELECT id FROM segments WHERE slug = 'aetherius') WHERE id = ?`).bind(agent.id).run();
  return agent;
}

const teamCall = (token: string) => (method: string, path: string, body?: unknown) =>
  call(`/ingest/team${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe('planning an upload', () => {
  it('keeps paths inside the upload', () => {
    expect(cleanPath('home.zip')).toBe('home.zip');
    expect(cleanPath('assets\\logo.svg')).toBe('assets/logo.svg');
    for (const bad of ['../x.png', '/etc/x.png', 'C:/x.png', 'a//b.png', 'a/../b.png', 'a:b.png', '']) expect(cleanPath(bad)).toBeNull();
  });

  it('drops the folder the browser puts in front of every file, and keeps it as the name', () => {
    expect(stripCommonRoot(['home/index.html', 'home/css/a.css'])).toEqual({ paths: ['index.html', 'css/a.css'], root: 'home' });
    expect(stripCommonRoot(['a.png', 'b.png'])).toEqual({ paths: ['a.png', 'b.png'], root: null });
  });

  it('refuses the whole upload over one bad file, before anything is stored', () => {
    const file = (name: string) => new File(['x'], name);
    expect(planUpload([file('a.png'), file('run.exe')], [], 'id')).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('run.exe') });
    expect(planUpload(Array.from({ length: MAX_FILES + 1 }, (_, i) => file(`${i}.png`)), [], 'id')).toMatchObject({ ok: false, error: expect.stringContaining('.zip') });
    expect(planUpload([], [], 'id')).toMatchObject({ ok: false, error: 'nenhum arquivo enviado' });
    expect(planUpload([file('a.png'), file('a.png')], [], 'id')).toMatchObject({ ok: false, error: expect.stringContaining('mesmo nome') });
  });
});

describe('/api/designs (owner)', () => {
  it('stores one file under its own upload and points at the file', async () => {
    const { res, body } = await upload([{ name: 'home.zip', body: 'PK-zip' }]);
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ label: 'home.zip', files: 1, bytes: 6 });
    expect(body.ref).toMatch(/^hub:uploads\/[a-f0-9-]{36}\/home\.zip$/);
    const object = await env.DESIGNS.get(body.ref.slice(4));
    expect(await object!.text()).toBe('PK-zip');
    expect(object!.httpMetadata?.contentType).toBe('application/zip');
  });

  it('stores a picked folder as one upload, the folder name as its label', async () => {
    const { body } = await upload([
      { name: 'index.html', path: 'home/index.html' },
      { name: 'a.css', path: 'home/css/a.css' },
    ]);
    expect(body).toMatchObject({ label: 'home', files: 2 });
    expect(body.ref).toMatch(/^hub:uploads\/[a-f0-9-]{36}\/$/);
    const listed = await env.DESIGNS.list({ prefix: body.ref.slice(4) });
    expect(listed.objects.map((o) => o.key.slice(body.ref.length - 4)).sort()).toEqual(['css/a.css', 'index.html']);
  });

  it('refuses what is not a design, and anyone without Access', async () => {
    expect((await upload([{ name: 'x.exe' }])).res.status).toBe(400);
    const anonymous = await call('/api/designs', { method: 'POST', body: new FormData() });
    expect(anonymous.status).toBe(401);
  });
});

describe('a request with a design', () => {
  it('keeps links, paths and uploads, and the widths', async () => {
    const { body: up } = await upload([{ name: 'home.zip' }]);
    const design = ['https://www.figma.com/design/AbC/Hub?node-id=1-2', 'G:\\designs\\home', up.ref];
    const res = await owner('POST', '/api/requests', { project: 'agent-hub', title: 'Nova home', design, designViewports: ['1440x900'] });
    expect(res.status).toBe(201);
    const { request } = (await res.json()) as { request: BacklogRequest };
    expect(request).toMatchObject({ design, designViewports: ['1440x900'] });
  });

  it('refuses an upload that is not there, and a reference that is none of the three', async () => {
    const ghost = `hub:uploads/${crypto.randomUUID()}/home.zip`;
    const missing = await owner('POST', '/api/requests', { project: 'agent-hub', title: 'Nova home', design: [ghost] });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toContain('envie de novo');
    expect((await owner('POST', '/api/requests', { project: 'agent-hub', title: 'Nova home', design: ['figma home'] })).status).toBe(400);
    expect((await owner('POST', '/api/requests', { project: 'agent-hub', title: 'Nova home', designViewports: ['1440'] })).status).toBe(400);
  });
});

describe('the team and the design', () => {
  it('downloads an uploaded folder file by file', async () => {
    const { body: up } = await upload([
      { name: 'desktop.png', body: 'png-1', path: 'telas/desktop.png' },
      { name: 'mobile.png', body: 'png-2', path: 'telas/mobile.png' },
    ]);
    const agent = await seedTeamAgent();
    const team = teamCall(agent.token);
    const { files } = (await (await team('GET', `/designs?prefix=${up.ref.slice(4)}`)).json()) as { files: { key: string; size: number }[] };
    expect(files.map((f) => f.key.split('/').pop())).toEqual(['desktop.png', 'mobile.png']);
    const file = await team('GET', `/designs/${files[0].key}`);
    expect(file.headers.get('Content-Type')).toBe('image/png');
    expect(await file.text()).toBe('png-1');
    expect((await team('GET', '/designs?prefix=../')).status).toBe(400);
    expect((await team('GET', `/designs/uploads/${crypto.randomUUID()}/x.png`)).status).toBe(404);
  });

  it('is not open to agents outside the team', async () => {
    const { body: up } = await upload([{ name: 'home.zip' }]);
    const stranger = await seedAgent();
    expect((await teamCall(stranger.token)('GET', `/designs/${up.ref.slice(4)}`)).status).toBe(403);
  });

  it('gives each board task its part of the design', async () => {
    const res = await owner('POST', '/api/requests', { project: 'agent-hub', title: 'Nova home', design: ['https://www.figma.com/design/AbC/Hub?node-id=1-2'] });
    const { request } = (await res.json()) as { request: BacklogRequest };
    const agent = await seedTeamAgent();
    const team = teamCall(agent.token);
    await team('POST', `/requests/${request.id}/claim`);
    const tasks = [
      { title: 'Rota da home', brief: 'api', areas: ['back-end'], criteria: ['ok'], complexity: 2, priority: 2 },
      { title: 'Tela da home', brief: 'tela', areas: ['front-end'], criteria: ['ok'], complexity: 3, priority: 2, design: request.design, designViewports: ['1440x900'] },
    ];
    const created = (await (await team('POST', `/requests/${request.id}/tasks`, { tasks })).json()) as { tasks: BoardTask[] };
    expect(created.tasks.map((t) => [t.title, t.design, t.designViewports])).toEqual([
      ['Rota da home', [], []],
      ['Tela da home', request.design, ['1440x900']],
    ]);
    const patched = (await (await team('PATCH', `/tasks/${created.tasks[0].id}`, { design: ['G:/designs/rota.png'] })).json()) as { task: BoardTask };
    expect(patched.task.design).toEqual(['G:/designs/rota.png']);
  });
});
