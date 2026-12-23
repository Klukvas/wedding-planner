import type { Locale } from '@wp/config/locales';
import { fill, mailStrings } from './messages.js';

export interface EmailContent {
  locale: Locale;
  brandName: string;
  subject: string;
  heading: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  note?: string;
  unsubscribeUrl?: string;
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const SERIF = "Georgia, 'Times New Roman', serif";
const SANS = '-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Arial, sans-serif';

/** Inline styles only: mail clients drop style sheets. All values are escaped here. */
export function renderEmail(content: EmailContent): { html: string; text: string } {
  const layout = mailStrings(content.locale).layout;
  const { action, note, unsubscribeUrl } = content;
  const paragraph = (text: string, color = '#3b3733', size = 16) =>
    `<p style="margin:0 0 16px;font-family:${SANS};font-size:${size}px;line-height:1.6;color:${color}">${escape(text)}</p>`;

  const button = action
    ? `<p style="margin:28px 0"><a href="${escape(action.url)}" style="display:inline-block;padding:14px 28px;background:#2b2825;color:#fbf8f2;font-family:${SANS};font-size:15px;text-decoration:none;border-radius:4px">${escape(action.label)}</a></p>` +
      paragraph(layout.fallbackLink, '#6f6961', 13) +
      `<p style="margin:0 0 16px;font-family:${SANS};font-size:13px;word-break:break-all"><a href="${escape(action.url)}" style="color:#6f6961">${escape(action.url)}</a></p>`
    : '';
  const unsubscribe = unsubscribeUrl
    ? ` · <a href="${escape(unsubscribeUrl)}" style="color:#8a837a">${escape(layout.unsubscribe)}</a>`
    : '';

  const html = `<!doctype html>
<html lang="${content.locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(content.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4efe6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4efe6"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fbf8f2;border:1px solid #e4ddd0"><tr><td style="padding:40px 32px">
<h1 style="margin:0 0 20px;font-family:${SERIF};font-weight:400;font-size:26px;line-height:1.3;color:#2b2825">${escape(content.heading)}</h1>
${content.paragraphs.map((p) => paragraph(p)).join('\n')}
${button}
${note ? paragraph(note, '#6f6961', 13) : ''}
</td></tr></table>
<p style="margin:16px 0 0;font-family:${SANS};font-size:12px;color:#8a837a">${escape(content.brandName)}${unsubscribe}</p>
</td></tr></table>
</body>
</html>`;

  const text = [
    content.heading,
    ...content.paragraphs,
    action ? `${action.label}: ${action.url}` : undefined,
    note,
    `— ${content.brandName}`,
    unsubscribeUrl ? `${fill(layout.unsubscribe, {})}: ${unsubscribeUrl}` : undefined,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { html, text };
}
