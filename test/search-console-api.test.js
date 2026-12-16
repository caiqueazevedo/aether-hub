import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultProperty, fetchSearchConsole, queryWindow, signJwt } from '../src/adsense/search-console-api.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = { client_email: 'auditor@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const NOW = Date.parse('2026-12-16T12:00:00Z');

async function withKeyFile(run) {
  const dir = await mkdtemp(path.join(tmpdir(), 'auditor-gsc-'));
  const keyFile = path.join(dir, 'key.json');
  await writeFile(keyFile, JSON.stringify(key));
  try {
    return await run(keyFile);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('signs a read-only RS256 assertion for the service account', () => {
  const [header, claims, signature] = signJwt(key, NOW).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  const body = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.equal(body.iss, key.client_email);
  assert.equal(body.scope, 'https://www.googleapis.com/auth/webmasters.readonly');
  assert.equal(body.aud, 'https://oauth2.googleapis.com/token');
  assert.equal(body.exp - body.iat, 3600);
  assert.ok(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature, 'base64url'));
});

test('derives the domain property and a 28-day window that skips the data lag', () => {
  assert.equal(defaultProperty('https://www.tools.codes/kynox'), 'sc-domain:tools.codes');
  assert.deepEqual(queryWindow(NOW), { startDate: '2026-11-16', endDate: '2026-12-13' });
});

test('exchanges the token and sums clicks and impressions', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('oauth2')) return json(200, { access_token: 'tok' });
    return json(200, { rows: [{ clicks: 3, impressions: 120 }, { clicks: 2, impressions: 80 }] });
  };
  const result = await withKeyFile((keyFile) => fetchSearchConsole({ keyFile, siteUrl: 'https://tools.codes', fetch, now: NOW }));
  assert.deepEqual(result, { clicks: 5, impressions: 200, indexedPages: null, days: 28, until: '2026-12-13', source: 'API (sc-domain:tools.codes)' });
  const token = new URLSearchParams(calls[0].init.body);
  assert.equal(token.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  assert.equal(calls[1].url, 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Atools.codes/searchAnalytics/query');
  assert.equal(calls[1].init.headers.authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(calls[1].init.body), { startDate: '2026-11-16', endDate: '2026-12-13', type: 'web' });
});

test('reports zero traffic when the API has no rows and uses an explicit property', async () => {
  let queried;
  const fetch = async (url) => {
    if (url.includes('oauth2')) return json(200, { access_token: 'tok' });
    queried = url;
    return json(200, {});
  };
  const result = await withKeyFile((keyFile) => fetchSearchConsole({ keyFile, property: 'https://tools.codes/', siteUrl: 'https://tools.codes', fetch, now: NOW }));
  assert.equal(result.clicks, 0);
  assert.equal(result.impressions, 0);
  assert.ok(queried.includes(encodeURIComponent('https://tools.codes/')));
});

test('surfaces the API error message when access is missing', async () => {
  const fetch = async (url) => (url.includes('oauth2')
    ? json(200, { access_token: 'tok' })
    : json(403, { error: { message: 'User does not have sufficient permission' } }));
  await assert.rejects(
    withKeyFile((keyFile) => fetchSearchConsole({ keyFile, siteUrl: 'https://tools.codes', fetch, now: NOW })),
    /searchAnalytics: HTTP 403 \(User does not have sufficient permission\)/
  );
});

test('rejects a key file without credentials', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'auditor-gsc-'));
  const keyFile = path.join(dir, 'key.json');
  await writeFile(keyFile, '{}');
  try {
    await assert.rejects(fetchSearchConsole({ keyFile, siteUrl: 'https://tools.codes', fetch: async () => json(200, {}) }), /client_email/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
