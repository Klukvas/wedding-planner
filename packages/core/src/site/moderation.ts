/** Checks for text that a generator wrote or that will be handed to one. */

const LINK =
  /(?:https?:\/\/|www\.|[\w.+-]+@[\w-]+\.\w|\b[\w-]+\.(?:com|net|org|ua|pl|eu|io|me|ru|info|xyz|link|ly|gg)\b)/i;
const PHONE = /\+?\d[\d ()-]{7,}\d/;

export const containsLink = (text: string): boolean => LINK.test(text);

/**
 * Keeps generated text to what an invitation could say: one paragraph or a few lines of plain
 * words, no markup, no links, no phone numbers. Returns an empty string when nothing is left.
 */
export function moderateText(text: string, max: number): string {
  const clean = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>{}`]/g, '')
    .replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/g,
      ' ',
    )
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/!+/g, '.')
    .replace(/\.{2,}/g, '.')
    .trim();
  if (containsLink(clean) || PHONE.test(clean)) return '';
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).trim();
}
