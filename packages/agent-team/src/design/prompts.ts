import { CAPTURE_TIME_TEXT } from './browser.ts';
import type { DesignBundle } from './bundle.ts';

/** What the Front-end is told when a task comes with a design. */
export function designBrief(bundle: DesignBundle): string {
  const screens = bundle.frames
    .map((f) => `- ${f.name}: reference \`${f.reference}\` (${f.width}×${f.height}${f.scale !== 1 ? `, device scale ${f.scale}` : ''}) → harness \`.design/preview/${f.name}.html\``)
    .join('\n');
  return `## Design: implement it exactly, pixel for pixel
The design bundle is in \`.design/\` (git ignores it; never commit it):
${screens}
${bundle.spec ? `- Spec with the exact values (boxes, spacing, colours, type, radii, borders, shadows): \`${bundle.spec}\`\n` : ''}${
    bundle.sourceDir ? `- The design's own HTML/CSS: \`${bundle.sourceDir}/\`. Its values are the truth.\n` : ''
  }${bundle.assets.length ? `- Assets (${bundle.assets.length}): ${bundle.assets.slice(0, 20).map((a) => `\`${a}\``).join(', ')}${bundle.assets.length > 20 ? '…' : ''}\n` : ''}
Read every reference image before writing code: that is the target.
${(bundle.notes ?? []).map((n) => `\n${n}`).join('')}
Screens are captured with prefers-reduced-motion: reduce and the page clock paused at
${CAPTURE_TIME_TEXT} (Date.now() is that moment): relative dates and anything
time-based in your harness must come out as they do in the reference.

1. Match every visible detail: layout, sizes, spacing, colours, typography (family,
   size, weight, line height, letter spacing), radii, borders, shadows, icon sizes
   and alignment. Take values from the spec${bundle.sourceDir ? ' and the source' : ''}; never estimate from the picture
   what the spec states.
2. Use a project token or utility only when its value is identical. Otherwise use
   the design's exact value, and name it in your final summary.
3. An icon: the project's icon library when it is the same glyph at the same size;
   otherwise copy the asset into the project. Fonts the design uses must load.
4. Write one harness per screen at the path above: an HTML page that renders the
   implemented UI with the design's exact content (texts, numbers, items) and
   nothing else. Copy the app's <head> (fonts, meta) from its index.html and load
   a module file next to it (\`<script type="module" src="./<screen>.tsx">\`; an
   inline module script fails in the dev server) that imports the app's global
   stylesheet and renders the real components. Style any wrapper inline (Tailwind
   does not scan \`.design/\`). The orchestrator serves the project's dev server,
   opens each harness at its screen's size and compares the screenshot with the
   reference; an error on the page fails the check. \`.design/preview/\` is the
   only part of \`.design/\` you may write: each reference is checked against its
   hash from the intake, and a changed reference blocks the task.
5. Change nothing the design does not show.`;
}

/** The measured difference, for a fix round. */
export function visualFix(report: string): string {
  return `## Visual check against the design
${report}

Read the reference, your screenshot and the crops of the worst regions (paths
above). Fix the biggest regions first; a size difference usually means spacing or
line height. Keep each harness rendering the same content. The harnesses live in
\`.design/preview/\`, which you may write; the references are checked by hash and
must stay as they are.`;
}

/** The measured difference, for the Front-end reviewing in a fresh session. */
export function visualReview(report: string): string {
  return `## Fidelity to the design (measured by code)
${report}

Read the reference and the implementation images and compare them detail by
detail: layout, spacing, typography, colours, radii, borders, shadows, icons. The
numbers are measured; you judge what they mean. A deviation a person would notice
is severity 4; a subtle one (a pixel or two, a close shade) is 3. A screen marked
"aceito pelo Caique" has a known difference he accepted, with its own follow-up:
it is not a finding.`;
}
