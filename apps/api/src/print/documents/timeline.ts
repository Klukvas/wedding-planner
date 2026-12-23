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
.day-head{border-bottom:0.35mm solid var(--ink);padding-bottom:4mm;text-align:center}
.day-head h1{font-size:28pt;font-weight:inherit;line-height:1.15}
.day-head .lead{font-size:8pt;margin:2mm 0 1.5mm}
.day-head .zone{font-size:8pt;margin-top:1.5mm}
.day-event h2{font-size:14pt;font-weight:inherit;line-height:1.25;padding:5mm 0 1.5mm;border-bottom:0.3mm solid var(--ink);break-after:avoid;display:flex;justify-content:space-between;align-items:baseline;gap:6mm}
.day-event .slot:last-child{break-before:avoid}
.day-event h2 small{font-family:'Golos Text';font-size:7.5pt;color:var(--muted);text-align:right}
.slot{display:grid;grid-template-columns:27mm 1fr;break-inside:avoid}
.slot-time{padding:2.4mm 5mm 2.4mm 0;text-align:right;border-right:0.3mm solid var(--rule);position:relative}
.slot-time b{display:block;font-size:15pt;font-weight:500;line-height:1.1}
.slot-time span{font-size:7.5pt;color:var(--muted);display:block}
.slot-time::after{content:'';position:absolute;right:-1.35mm;top:4.2mm;width:2.4mm;height:2.4mm;border-radius:50%;background:#fff;border:0.35mm solid var(--accent)}
.slot-body{padding:2.4mm 0 2.4mm 7mm;border-bottom:0.2mm solid var(--rule);overflow-wrap:anywhere;min-width:0}
.slot-title{font-size:12pt;font-weight:500;line-height:1.3}
.slot-note{font-size:9pt;margin-top:1mm;color:var(--muted);white-space:pre-line}
.slot-meta{font-size:8.5pt;margin-top:1mm}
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
  const zone = (event: TimelineDocumentEvent) =>
    fill(strings.zone, {
      zone: event.timezone ? zoneCaption(event.timezone, context.locale, event.zone) : event.zone,
    });
  // The offset differs only across a change of clocks; said once when it can be.
  const zones = [...new Set(events.map(zone))];
  // One event names itself in the heading; several get a heading each and follow one another.
  const single = events.length === 1;
  const blocks = events.map((event) => {
    const heading = single
      ? ''
      : `<h2 class="display"><span>${esc(event.subtitle)}</span>${zones.length > 1 ? `<small>${esc(zone(event))}</small>` : ''}</h2>`;
    return `<div class="day-event">${heading}${event.items.map(slot).join('')}</div>`;
  });
  const lead = [strings.timelineTitle, ...(single ? [events[0]!.subtitle] : [])];
  const html = `<section class="flow day">
<header class="day-head"><h1 class="display">${esc(coupleLine(context))}</h1>
<p class="lead caps muted">${lead.map(esc).join(' · ')}</p>
<div>${sprig(36)}</div>${zones.length === 1 ? `<p class="zone muted">${esc(zones[0]!)}</p>` : ''}</header>
${blocks.join('')}
</section>`;
  return { css: CSS, html };
}
