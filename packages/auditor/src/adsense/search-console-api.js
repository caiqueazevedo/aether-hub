import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DAY = 86400000;
const DATA_LAG_DAYS = 3;

const base64url = (value) => Buffer.from(value).toString('base64url');
const isoDate = (time) => new Date(time).toISOString().slice(0, 10);

export function signJwt(key, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: key.token_uri || TOKEN_URL, iat: issuedAt, exp: issuedAt + 3600 }));
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(key.private_key, 'base64url');
  return `${header}.${claims}.${signature}`;
}

export function defaultProperty(siteUrl) {
  return `sc-domain:${new URL(siteUrl).hostname.replace(/^www\./, '')}`;
}

export function queryWindow(now = Date.now(), days = 28) {
  const end = now - DATA_LAG_DAYS * DAY;
  return { startDate: isoDate(end - (days - 1) * DAY), endDate: isoDate(end) };
}

async function readJson(response, step) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${step}: HTTP ${response.status}${body.error_description || body.error?.message ? ` (${body.error_description || body.error.message})` : ''}`);
  return body;
}

export async function fetchSearchConsole({ keyFile, property, siteUrl, days = 28, fetch = globalThis.fetch, now = Date.now() }) {
  const key = JSON.parse(await readFile(keyFile, 'utf8'));
  if (!key.client_email || !key.private_key) throw new Error('arquivo da conta de serviço sem client_email ou private_key');
  const tokenResponse = await fetch(key.token_uri || TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(key, now) }).toString()
  });
  const { access_token: token } = await readJson(tokenResponse, 'token');
  const site = property || defaultProperty(siteUrl);
  const window = queryWindow(now, days);
  const queryResponse = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...window, type: 'web' })
  });
  const { rows = [] } = await readJson(queryResponse, 'searchAnalytics');
  const total = (field) => rows.reduce((sum, row) => sum + (row[field] ?? 0), 0);
  return { clicks: total('clicks'), impressions: total('impressions'), indexedPages: null, days, until: window.endDate, source: `API (${site})` };
}
