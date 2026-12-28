import { relative, resolve } from 'node:path';

/** The specialists of the Aetherius team, one per area of a codebase. */
export const AREAS = ['front-end', 'back-end', 'cloud'] as const;
export type Area = (typeof AREAS)[number];

export interface AreaMap {
  areas: Record<Area, string[]>;
  /** Paths every specialist may touch (package.json, lockfile…). */
  shared: string[];
}

/**
 * Minimal glob → RegExp: `**` any depth, `*` within one segment, `?` one
 * character. Enough for ownership maps; not a full glob implementation.
 */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // "**/" matches zero or more directories; a trailing "**" matches everything below.
        const slash = glob[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/** Repo-relative, forward slashes: what the globs are written against. */
export function toRepoPath(path: string, root: string): string {
  return relative(resolve(root), resolve(root, path)).replace(/\\/g, '/');
}

export function matchesAny(repoPath: string, globs: string[]): boolean {
  return globs.some((g) => globToRegExp(g).test(repoPath));
}

/** The area that owns a file, or null when no area claims it. */
export function ownerOf(repoPath: string, map: AreaMap): Area | null {
  return AREAS.find((area) => matchesAny(repoPath, map.areas[area])) ?? null;
}

/** What a role may edit: a specialist its area plus the shared paths. */
export function writableFor(area: Area, map: AreaMap): string[] {
  return [...map.areas[area], ...map.shared];
}

/**
 * Who fixes a review finding: the owner of the file it names. A reviewer flags
 * what breaks its area even in another area's file, and the specialist who
 * raised it could not edit that file. Shared or unmapped files stay with the
 * reviewer's area, which may edit shared paths.
 */
export function fixerOf(finding: { file: string; area: Area }, map: AreaMap, root: string): Area {
  return (finding.file ? ownerOf(toRepoPath(finding.file, root), map) : null) ?? finding.area;
}

/** Writes a specialist was refused because another area owns them: its request to that area. */
export interface AreaRequest {
  from: Area;
  to: Area;
  paths: string[];
  /** The requester's final summary, where it was told to say what must change and why. */
  note: string;
}

/** Groups refused paths by owning area; paths no area owns come back apart. */
export function requestsFrom(from: Area, paths: string[], note: string, map: AreaMap): { requests: AreaRequest[]; unowned: string[] } {
  const byOwner = new Map<Area, string[]>();
  const unowned: string[] = [];
  for (const path of new Set(paths)) {
    const owner = ownerOf(path, map);
    if (!owner || owner === from) unowned.push(path);
    else byOwner.set(owner, [...(byOwner.get(owner) ?? []), path]);
  }
  return { requests: [...byOwner].map(([to, owned]) => ({ from, to, paths: owned, note })), unowned };
}

/**
 * Which specialists should fix a failing check: the owners of the files the
 * output mentions. Falls back to the last area that worked on the task when
 * the output names no file an area owns.
 */
export function routeFailure(output: string, map: AreaMap, implemented: Area[]): Area[] {
  const mentioned = new Set<Area>();
  for (const m of output.matchAll(/[\w@./\\-]+\.[A-Za-z]{1,5}\b/g)) {
    const owner = ownerOf(m[0].replace(/\\/g, '/').replace(/^\.\//, ''), map);
    if (owner && implemented.includes(owner)) mentioned.add(owner);
  }
  if (mentioned.size) return implemented.filter((a) => mentioned.has(a));
  return implemented.length ? [implemented[implemented.length - 1]] : [];
}
