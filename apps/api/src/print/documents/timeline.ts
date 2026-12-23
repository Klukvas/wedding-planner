/** The day plan for the photographer, the host, the kitchen and the venue. */
import { zoneCaption } from '@wp/core/print';
import { coupleLine, esc, sprig, type DocumentContext, type DocumentPart } from '../html.js';
import { fill } from '../strings.js';

export interface TimelineRow {
  startTime: string;
  dayOffset: number;
  durationMin: number | null;
  title: string;
  description: string | null;
  responsible: string | null;
  location: string | null;
}

export interface TimelineDocumentEvent {
  subtitle: string;
  /** Zone label such as "GMT+3". */
  zone: string;
  /** IANA zone of the wedding; with it the caption names the city. */
  timezone?: string;
  items: TimelineRow[];
}

const CSS = `
.day h1{font-size:28pt;font-weight:inherit;line-height:1.15;text-align:center}
.day .lead{font-size:8pt;margin:2mm 0 1.5mm;text-align:center}
.day header{border-bottom:0.35mm solid var(--ink);padding-bottom:3mm;text-align:center}
.slot{display:grid;grid-template-columns:27mm 1fr;break-inside:avoid}
.slot-time{padding:4mm 5mm 4mm 0;text-align:right;border-right:0.3mm solid var(--rule);position:relative}
.slot-time b{display:block;font-size:17pt;font-weight:500;line-height:1.1}
.slot-time span{font-size:7.5pt;color:var(--muted);display:block}
.slot-time::after{content:'';position:absolute;right:-1.35mm;top:6.2mm;width:2.4mm;height:2.4mm;border-radius:50%;background:#fff;border:0.35mm solid var(--accent)}
.slot-body{padding:4mm 0 4mm 7mm;border-bottom:0.2mm solid var(--rule);overflow-wrap:anywhere;min-width:0}
.slot-title{font-size:13pt;font-weight:500;line-height:1.3}
.slot-note{font-size:9.5pt;margin-top:1mm;color:var(--muted);white-space:pre-line}
.slot-meta{font-size:8.5pt;margin-top:1.5mm}
.slot-meta span+span::before{content:'·';margin:0 2mm;color:var(--muted)}`;

export function timelineDocument(
  events: readonly TimelineDocumentEvent[],
  context: DocumentContext,
): DocumentPart {
  const { strings } = context;
  const duration = (minutes: number) =>
    [
      minutes >= 60 ? fill(strings.hours, { count: Math.floor(minutes / 60) }) : '',
      minutes % 60 ? fill(strings.minutes, { count: minutes % 60 }) : '',
    ]
      .filter(Boolean)
      .join(' ');
  const slot = (item: TimelineRow) => {
    const meta = [item.location, item.responsible]
      .filter((v): v is string => Boolean(v))
      .map((v) => `<span>${esc(v)}</span>`)
      .join('');
    const under = item.dayOffset > 0 ? strings.nextDay : '';
    return `<div class="slot"><div class="slot-time"><b class="num">${esc(item.startTime)}</b>${
      item.durationMin ? `<span>${esc(duration(item.durationMin))}</span>` : ''
    }${under ? `<span>${esc(under)}</span>` : ''}</div>
<div class="slot-body"><div class="slot-title">${esc(item.title)}</div>${
      item.description ? `<div class="slot-note">${esc(item.description)}</div>` : ''
    }${meta ? `<div class="slot-meta">${meta}</div>` : ''}</div></div>`;
  };
  const html = events
    .map(
      (event) => `<section class="flow day">
<header><h1 class="display">${esc(coupleLine(context))}</h1>
<p class="lead caps muted">${esc(strings.timelineTitle)} · ${esc(event.subtitle)}</p>
<div>${sprig(36)}</div>
<p class="muted" style="font-size:8pt;margin-top:1.500mm">${esc(
        fill(strings.zone, {
          zone: event.timezone
            ? zoneCaption(event.timezone, context.locale, event.zone)
            : event.zone,
        }),
      )}</p></header>
${event.items.map(slot).join('')}
</section>`,
    )
    .join('');
  return { css: CSS, html };
}
