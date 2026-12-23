import { getBrand } from '@wp/config/brand';

/** The tab icon: the brand's initials on paper, so a renamed product renames its icon too. */
export const contentType = 'image/svg+xml';
export const size = { width: 64, height: 64 };
export const dynamic = 'force-dynamic';

const escape = (text: string) => text.replace(/[<>&'"]/g, (char) => `&#${char.charCodeAt(0)};`);

export function initials(name: string): string {
  const letters = name
    .split(/[\s\-–—&+]+/)
    .map((word) => Array.from(word)[0] ?? '')
    .filter((letter) => /[\p{L}\p{N}]/u.test(letter));
  return letters.slice(0, 2).join('').toLocaleUpperCase() || '·';
}

export default function Icon() {
  const mark = initials(getBrand().name);
  // Colours of the design tokens; an icon cannot read the stylesheet.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<rect width="64" height="64" rx="12" fill="#22201c"/>
<rect x="6" y="6" width="52" height="52" rx="7" fill="none" stroke="#fcfaf5" stroke-opacity=".35"/>
<text x="32" y="33" fill="#fcfaf5" font-family="'Cormorant Garamond',Georgia,'Times New Roman',serif" font-size="${mark.length > 1 ? 27 : 38}" text-anchor="middle" dominant-baseline="central">${escape(mark)}</text>
</svg>`;
  return new Response(svg, { headers: { 'content-type': contentType } });
}
