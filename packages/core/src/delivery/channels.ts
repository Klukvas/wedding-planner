/** Share links of the messengers, exactly as the brief lays them out. Pure; browser and node. */

/** `text` never contains the link: every channel adds it in its own way. */
export interface ShareContent {
  url: string;
  text: string;
}

/**
 * Viber cuts longer forwarded texts, and the link stands at the end, so the words give way first.
 */
export const VIBER_TEXT_LIMIT = 200;
/** Keeps a pasted or hand-edited text within what a share link can carry. */
export const SHARE_TEXT_LIMIT = 700;

const ELLIPSIS = '…';

// encodeURIComponent throws on half of a surrogate pair.
const wellFormed = (value: string) => value.replace(/\p{Surrogate}/gu, '\uFFFD');
const encode = (value: string) => encodeURIComponent(wellFormed(value));

/** Cuts at a word boundary when there is one nearby, never inside a character. */
export function clipText(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = '';
  for (const char of value) {
    if (out.length + char.length > max - ELLIPSIS.length) break;
    out += char;
  }
  const space = out.lastIndexOf(' ');
  return `${(space > out.length / 2 ? out.slice(0, space) : out).trimEnd()}${ELLIPSIS}`;
}

/** An edited text may repeat the link; it must appear once. */
function words({ url, text }: ShareContent, max = SHARE_TEXT_LIMIT): string {
  const without = url ? text.split(url).join('') : text;
  return clipText(without.trim(), max);
}

const joined = (content: ShareContent, separator: string, max?: number) => {
  const text = words(content, max);
  return text ? `${text}${separator}${content.url}` : content.url;
};

/** Text for the clipboard. */
export const plainShareText = (content: ShareContent): string => joined(content, '\n');

export const telegramShareUrl = (content: ShareContent): string =>
  `https://t.me/share/url?url=${encode(content.url)}&text=${encode(words(content))}`;

/** Digits of an E.164 number without the plus, or null when it is not one. */
export function phoneDigits(phoneE164: string | null | undefined): string | null {
  return phoneE164 && /^\+[1-9]\d{6,14}$/.test(phoneE164) ? phoneE164.slice(1) : null;
}

export function whatsappShareUrl(content: ShareContent, phoneE164?: string | null): string {
  const digits = phoneDigits(phoneE164) ?? '';
  return `https://wa.me/${digits}?text=${encode(joined(content, ' '))}`;
}

export function viberShareUrl(content: ShareContent): string {
  const room = Math.max(0, VIBER_TEXT_LIMIT - content.url.length - 1);
  const text = room > ELLIPSIS.length ? words(content, room) : '';
  return `viber://forward?text=${encode(text ? `${text}\n${content.url}` : content.url)}`;
}

/** Argument of navigator.share(). */
export const sharePayload = (content: ShareContent, title: string) => ({
  title,
  text: words(content),
  url: content.url,
});

export function channelLinks(content: ShareContent, title: string, phoneE164?: string | null) {
  return {
    telegram: telegramShareUrl(content),
    whatsapp: whatsappShareUrl(content, phoneE164),
    viber: viberShareUrl(content),
    copy: plainShareText(content),
    share: sharePayload(content, title),
  };
}
export type ChannelLinks = ReturnType<typeof channelLinks>;
