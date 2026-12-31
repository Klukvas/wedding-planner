import type { Locale } from '@wp/config/locales';
import { mailStrings } from './messages.js';

export interface EmailContent {
  locale: Locale;
  brandName: string;
  subject: string;
  /** Small capitals above the heading, as on a printed card. */
  eyebrow?: string;
  heading: string;
  paragraphs: string[];
  /** Short facts shown as ruled rows. */
  details?: string[];
  action?: { label: string; url: string };
  note?: string;
  guestPrivacy?: { source: string; policy: string; url?: string };
  unsubscribeUrl?: string;
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

// Fonts that mail clients have: webfonts are blocked by most of them.
const SERIF = "Georgia, 'Times New Roman', Times, serif";

// Direction 1 of design/system.md.
const BURGUNDY = '#6D2A3C';
const BURGUNDY_DARK = '#9A4A62';
// Hex copies of tokens.css — no CSS in mail clients.
const LIGHT = {
  bg: '#EAF1F5',
  paper: '#FFFFFF',
  ink: '#1F2326',
  soft: '#38444A',
  muted: '#4C595F',
  rule: '#B3C4CD',
  onInk: '#FFFFFF',
};
const DARK = {
  bg: '#14191C',
  paper: '#1F2326',
  ink: '#F6E4E9',
  soft: '#F6E4E9',
  muted: '#D3B3BD',
  rule: '#647A86',
  onInk: '#FFFFFF',
};

// Only a refinement: the inline light colours stand on their own where style blocks are dropped.
const DARK_STYLES = `:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (prefers-color-scheme:dark){
.wp-bg{background:${DARK.bg}!important}
.wp-paper{background:${DARK.paper}!important}
.wp-rule{border-color:${DARK.rule}!important}
.wp-ink{color:${DARK.ink}!important}
.wp-soft{color:${DARK.soft}!important}
.wp-muted{color:${DARK.muted}!important}
.wp-button{background:${BURGUNDY_DARK}!important}
.wp-button a{color:${DARK.onInk}!important}
}
@media (max-width:480px){.wp-pad{padding:36px 22px!important}.wp-title{font-size:30px!important}}`;

const table = (attributes: string, rows: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ${attributes}>${rows}</table>`;

/** Table layout and inline styles, the common ground of mail clients. All values are escaped here. */
export function renderEmail(content: EmailContent): { html: string; text: string } {
  const layout = mailStrings(content.locale).layout;
  const { eyebrow, details = [], action, note, guestPrivacy, unsubscribeUrl } = content;
  const paragraph = (text: string, kind: 'soft' | 'muted' = 'soft', size = 17) =>
    `<p class="wp-${kind}" style="margin:0 0 14px;font-family:${SERIF};font-size:${size}px;line-height:1.6;color:${LIGHT[kind]}">${escape(text)}</p>`;

  const rows = details.length
    ? table(
        'width="100%" style="margin:22px 0 4px"',
        details
          .map(
            (line) =>
              `<tr><td class="wp-rule wp-ink" align="center" style="border-top:1px solid ${LIGHT.rule};padding:11px 4px;font-family:${SERIF};font-size:16px;line-height:1.5;color:${LIGHT.ink}">${escape(line)}</td></tr>`,
          )
          .join('') +
          `<tr><td class="wp-rule" style="border-top:1px solid ${LIGHT.rule};font-size:0;line-height:0">&nbsp;</td></tr>`,
      )
    : '';
  const button = action
    ? table(
        'align="center" style="margin:28px auto 22px"',
        `<tr><td class="wp-button" align="center" bgcolor="${BURGUNDY}" style="background:${BURGUNDY};border-radius:4px"><a href="${escape(action.url)}" style="display:inline-block;padding:15px 34px;font-family:${SERIF};font-size:16px;color:${LIGHT.onInk};text-decoration:none">${escape(action.label)}</a></td></tr>`,
      ) +
      paragraph(layout.fallbackLink, 'muted', 13) +
      `<p style="margin:0 0 14px;font-family:${SERIF};font-size:13px;line-height:1.5;word-break:break-all"><a class="wp-muted" href="${escape(action.url)}" style="color:${LIGHT.muted}">${escape(action.url)}</a></p>`
    : '';
  const policy = guestPrivacy?.url
    ? `<a class="wp-ink" href="${escape(guestPrivacy.url)}" rel="noreferrer noopener" referrerpolicy="no-referrer" style="display:inline-block;min-height:44px;line-height:44px;font-family:${SERIF};font-size:15px;color:${LIGHT.ink};text-decoration:underline">${escape(guestPrivacy.policy)}</a>`
    : '';
  const unsubscribe = unsubscribeUrl
    ? ` &middot; <a class="wp-muted" href="${escape(unsubscribeUrl)}" style="color:${LIGHT.muted}">${escape(layout.unsubscribe)}</a>`
    : '';

  const card = `<tr><td class="wp-pad wp-rule" align="center" style="border:1px solid ${LIGHT.rule};padding:44px 40px 30px;text-align:center">
${eyebrow ? `<p class="wp-muted" style="margin:0 0 18px;font-family:${SERIF};font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:${LIGHT.muted}">${escape(eyebrow)}</p>` : ''}
<h1 class="wp-ink wp-title" style="margin:0 0 18px;font-family:${SERIF};font-weight:400;font-size:34px;line-height:1.25;color:${LIGHT.ink};word-break:break-word">${escape(content.heading)}</h1>
${table('align="center" style="margin:0 auto 22px"', `<tr><td class="wp-rule" width="48" style="border-top:1px solid ${LIGHT.rule};font-size:0;line-height:0">&nbsp;</td></tr>`)}
${content.paragraphs.map((p) => paragraph(p)).join('\n')}
${rows}
${button}
${note ? paragraph(note, 'muted', 13) : ''}${guestPrivacy ? paragraph(guestPrivacy.source, 'soft', 15) + policy : ''}
</td></tr>`;

  const html = `<!doctype html>
<html lang="${content.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escape(content.subject)}</title>
<style>${DARK_STYLES}</style>
</head>
<body class="wp-bg" style="margin:0;padding:0;background:${LIGHT.bg}">
${table(
  `class="wp-bg" width="100%" bgcolor="${LIGHT.bg}" style="background:${LIGHT.bg}"`,
  `<tr><td align="center" style="padding:28px 12px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
${table(
  `class="wp-paper" width="100%" bgcolor="${LIGHT.paper}" style="max-width:600px;background:${LIGHT.paper}"`,
  // A double hairline frame.
  `<tr><td style="padding:8px">${table(
    `class="wp-rule" width="100%" style="border:1px solid ${LIGHT.rule}"`,
    `<tr><td style="padding:4px">${table('width="100%"', card)}</td></tr>`,
  )}</td></tr>`,
)}
<!--[if mso]></td></tr></table><![endif]-->
<p class="wp-muted" style="margin:18px 0 0;font-family:${SERIF};font-size:12px;color:${LIGHT.muted}">${escape(content.brandName)}${unsubscribe}</p>
</td></tr>`,
)}
</body>
</html>`;

  const text = [
    eyebrow,
    content.heading,
    ...content.paragraphs,
    details.join('\n') || undefined,
    action ? `${action.label}: ${action.url}` : undefined,
    note,
    guestPrivacy?.source,
    guestPrivacy?.url ? `${guestPrivacy.policy}: ${guestPrivacy.url}` : undefined,
    `— ${content.brandName}`,
    unsubscribeUrl ? `${layout.unsubscribe}: ${unsubscribeUrl}` : undefined,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { html, text };
}
