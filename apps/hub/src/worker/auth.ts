import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AgentRow, CollectorRow, HubEnv } from './env';

// --- Dashboard: Cloudflare Access -------------------------------------------

interface Jwk extends JsonWebKey {
  kid: string;
}

const JWKS_TTL_MS = 3_600_000;
let jwksCache: { domain: string; keys: Jwk[]; fetchedAt: number } | null = null;

async function accessKeys(domain: string, force = false): Promise<Jwk[]> {
  const now = Date.now();
  if (!force && jwksCache && jwksCache.domain === domain && now - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const res = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`JWKS do Access respondeu ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  jwksCache = { domain, keys, fetchedAt: now };
  return keys;
}

function b64urlDecode(part: string): Uint8Array {
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/**
 * Verifies an Access JWT and returns who it is for, or null when it is not valid
 * for this app: a person's email, or `service:<name>` for a service token (the
 * team's), whose JWT carries `common_name` instead of `email`.
 */
export async function verifyAccessJwt(token: string, domain: string, aud: string, now = Date.now()): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;

  let header: { alg?: string; kid?: string };
  let claims: { aud?: string | string[]; exp?: number; nbf?: number; iss?: string; email?: string; common_name?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
    claims = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || !header.kid) return null;

  let jwk = (await accessKeys(domain)).find((k) => k.kid === header.kid);
  // Access rotates keys; an unknown kid means our cache is older than the rotation.
  if (!jwk) jwk = (await accessKeys(domain, true)).find((k) => k.kid === header.kid);
  if (!jwk) return null;

  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;

  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(aud)) return null;
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) return null;
  // A minute of skew between Access and this isolate is tolerated.
  if (typeof claims.nbf === 'number' && claims.nbf * 1000 > now + 60_000) return null;
  if (claims.iss !== `https://${domain}`) return null;
  return claims.email ?? (claims.common_name ? `service:${claims.common_name}` : null);
}

/**
 * Gate for everything the dashboard calls. Access already blocks at the edge;
 * this re-checks the assertion so a misrouted request (workers.dev URL, a
 * disabled Access app) cannot read the fleet. Fails closed when unconfigured.
 */
export const requireAccess: MiddlewareHandler<HubEnv> = async (c, next) => {
  if (c.env.ENVIRONMENT === 'dev') {
    c.set('userEmail', 'dev@localhost');
    return next();
  }
  const { ACCESS_TEAM_DOMAIN: domain, ACCESS_AUD: aud } = c.env;
  if (!domain || !aud) return c.json({ error: 'Access nao configurado' }, 500);

  const token = c.req.header('Cf-Access-Jwt-Assertion') ?? getCookie(c, 'CF_Authorization');
  if (!token) return c.json({ error: 'Nao autenticado' }, 401);

  const email = await verifyAccessJwt(token, domain, aud);
  if (!email) return c.json({ error: 'Nao autenticado' }, 401);
  c.set('userEmail', email);
  return next();
};

// --- Agents: bearer token ---------------------------------------------------

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateAgentToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `ah_${b64}`;
}

async function bearerHash(c: Context<HubEnv>): Promise<string | null> {
  const match = /^Bearer\s+(\S+)$/i.exec(c.req.header('Authorization') ?? '');
  return match ? sha256Hex(match[1]) : null;
}

async function agentFromBearer(c: Context<HubEnv>): Promise<AgentRow | null> {
  const hash = await bearerHash(c);
  if (!hash) return null;
  return c.env.DB.prepare('SELECT * FROM agents WHERE token_hash = ? AND archived_at IS NULL').bind(hash).first<AgentRow>();
}

/** Gate for Claude Code hooks: the token is a project's collector, not an agent. */
export const requireCollector: MiddlewareHandler<HubEnv> = async (c, next) => {
  const hash = await bearerHash(c);
  const collector = hash ? await c.env.DB.prepare('SELECT * FROM collectors WHERE token_hash = ?').bind(hash).first<CollectorRow>() : null;
  if (!collector) return c.json({ error: 'Token de coletor invalido' }, 401);
  c.set('collector', collector);
  return next();
};

/** Gate for agent-facing routes; the token identifies the agent, so no slug is trusted from the body. */
export const requireAgent: MiddlewareHandler<HubEnv> = async (c, next) => {
  const agent = await agentFromBearer(c);
  if (!agent) return c.json({ error: 'Token de agente invalido' }, 401);
  c.set('agent', agent);
  return next();
};
