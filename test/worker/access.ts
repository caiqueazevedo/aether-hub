import { vi } from 'vitest';

const DOMAIN = 'team.cloudflareaccess.com';
const KID = 'test-kid';

let keyPair: CryptoKeyPair | null = null;

async function keys() {
  keyPair ??= (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  return keyPair;
}

function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Serves our test key as the Access JWKS for every fetch to the certs URL. */
export async function mockAccessJwks() {
  const pub = await crypto.subtle.exportKey('jwk', (await keys()).publicKey);
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `https://${DOMAIN}/cdn-cgi/access/certs`) {
      return Response.json({ keys: [{ ...pub, kid: KID, alg: 'RS256' }] });
    }
    return realFetch(input, init);
  });
}

export async function mintAccessJwt(claims: Record<string, unknown> = {}, kid = KID): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const body = b64url(
    JSON.stringify({
      aud: ['test-aud'],
      iss: `https://${DOMAIN}`,
      email: 'caique@example.com',
      exp: Math.floor(Date.now() / 1000) + 600,
      ...claims,
    }),
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', (await keys()).privateKey, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}

export const ACCESS = { DOMAIN, AUD: 'test-aud' };
