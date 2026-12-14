import seo from './seo.js';
import security from './security.js';
import images from './images.js';
import text from './text.js';
import usability from './usability.js';
import accessibility from './accessibility.js';
import performance from './performance.js';
import technical from './technical.js';
import privacy from './privacy.js';
import mobile from './mobile.js';
import code from './code.js';
import responsive from './responsive.js';

export const AUDITS = [seo, security, performance, accessibility, technical, privacy, mobile, responsive, images, code, usability, text];

export function selectAudits(ids) {
  if (!ids?.length) return AUDITS;
  const known = new Map(AUDITS.map((audit) => [audit.id, audit]));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`Categorias desconhecidas: ${unknown.join(', ')}. Disponíveis: ${[...known.keys()].join(', ')}`);
  return ids.map((id) => known.get(id));
}
