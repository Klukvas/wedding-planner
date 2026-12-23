/** One composition per template family, each recognisably the invitation it links to. */
/* eslint-disable @next/next/no-img-element -- drawn by the image renderer, not a browser */
import type { TemplateKey } from '@wp/core/contracts/site';
import type { ReactElement } from 'react';
import { oliveBranch } from '@/components/botanical/olive';
import { UMBEL, UMBEL_VIEW } from '../evening/umbel';
import { CITRUS_VIEW, citrusBranch } from '../lemon/citrus';
import {
  dateParts,
  dotted,
  drawing,
  fitNames,
  fitsOneLine,
  initial,
  OG_SIZE,
  Stack,
  type Art,
} from './shared';

const full = { display: 'flex', width: OG_SIZE.width, height: OG_SIZE.height } as const;

function Olive(art: Art) {
  const { tokens, face, partners, connector } = art;
  const single = fitsOneLine(`${partners[0]} ${connector} ${partners[1]}`, face, 92, 1020);
  const size = single
    ? 92
    : fitNames(partners, face, { ideal: 92, room: 1000, height: 290, leading: 1.02 });
  const branch = size * 3 > 240 && !single ? 380 : 560;
  return (
    <div style={{ ...full, padding: 26, background: tokens.bg, color: tokens.ink }}>
      <div
        style={{
          display: 'flex',
          width: '100%',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: tokens.paper,
          border: `2px solid ${tokens.rule}`,
        }}
      >
        <img
          alt=""
          width={branch}
          height={Math.round(branch * 0.29)}
          style={{ marginBottom: 20, flexShrink: 0 }}
          src={drawing(
            520,
            150,
            tokens.accent,
            1.1,
            oliveBranch({ width: 520, height: 150, seed: 7, leaves: 17, fruits: 5 }),
          )}
        />
        {single ? (
          <div style={{ display: 'flex', alignItems: 'center', fontSize: size }}>
            {partners[0]}
            <div
              style={{
                display: 'flex',
                margin: '0 20px',
                fontSize: size * 0.46,
                fontStyle: art.italic ? 'italic' : 'normal',
                color: tokens.accent,
              }}
            >
              {connector}
            </div>
            {partners[1]}
          </div>
        ) : (
          <Stack art={art} size={size} room={1000} />
        )}
        <div
          style={{
            display: 'flex',
            marginTop: 26,
            padding: '8px 28px',
            borderTop: `1px solid ${tokens.rule}`,
            borderBottom: `1px solid ${tokens.rule}`,
            fontSize: 34,
            letterSpacing: 4,
            color: tokens.inkMuted,
          }}
        >
          {dotted(art.date)}
        </div>
      </div>
    </div>
  );
}

function Evening(art: Art) {
  const { tokens, face, partners } = art;
  const size = fitNames(partners, face, { ideal: 120, room: 720, height: 380, leading: 1.02 });
  const { day, month, year } = dateParts(art.date);
  return (
    <div style={{ ...full, position: 'relative', background: tokens.paper, color: tokens.ink }}>
      <img
        alt=""
        width={440}
        height={629}
        style={{ position: 'absolute', right: 0, top: -16 }}
        src={drawing(UMBEL_VIEW.width, UMBEL_VIEW.height, tokens.accent, 1.1, UMBEL)}
      />
      <div
        style={{
          display: 'flex',
          width: 860,
          flexDirection: 'column',
          justifyContent: 'flex-end',
          padding: '56px 72px',
        }}
      >
        <Stack art={art} size={size} room={720} align="flex-start" />
        <div
          style={{
            display: 'flex',
            marginTop: 32,
            paddingTop: 22,
            borderTop: `1px solid ${tokens.rule}`,
            fontSize: 38,
            letterSpacing: 6,
            color: tokens.inkMuted,
          }}
        >
          {`${day} · ${month} · ${year}`}
        </div>
      </div>
    </div>
  );
}

function Poster(art: Art) {
  const { tokens, face, partners } = art;
  const size = fitNames(partners, art.italic ? `${face}:italic` : face, {
    ideal: 140,
    room: 640,
    height: 510,
    leading: 1,
  });
  const { day, month, year } = dateParts(art.date);
  return (
    <div style={{ ...full, background: tokens.paper, color: tokens.ink }}>
      <div
        style={{
          display: 'flex',
          width: 740,
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '0 48px',
          fontStyle: art.italic ? 'italic' : 'normal',
        }}
      >
        <Stack art={art} size={size} room={640} leading={1} align="flex-start" />
      </div>
      <div
        style={{
          display: 'flex',
          width: 460,
          flexDirection: 'column',
          justifyContent: 'flex-end',
          alignItems: 'flex-start',
          padding: 44,
          background: tokens.accent,
          color: tokens.paper,
        }}
      >
        <div style={{ display: 'flex', fontSize: 200, lineHeight: 1 }}>{day}</div>
        <div style={{ display: 'flex', fontSize: 200, lineHeight: 1 }}>{month}</div>
        <div
          style={{
            display: 'flex',
            alignSelf: 'stretch',
            marginTop: 24,
            paddingTop: 18,
            borderTop: `1px solid ${tokens.paper}`,
            fontSize: 44,
            letterSpacing: 8,
          }}
        >
          {year}
        </div>
      </div>
    </div>
  );
}

/** The branch with the fills the page gives it through its stylesheet. */
const citrus = (accent: string, paper: string) =>
  citrusBranch()
    .replace('class="hair"', 'stroke-width="0.6"')
    .replace('class="fruit"', `fill="${accent}"`)
    .replace('class="pores"', `stroke="${paper}" stroke-width="2.2"`)
    .replace('class="shine"', `stroke="${paper}" stroke-width="2.5"`);

function Lemon(art: Art) {
  const { tokens, face, partners, connector } = art;
  const single = fitsOneLine(`${partners[0]} ${connector} ${partners[1]}`, face, 72, 720);
  const size = single
    ? 72
    : fitNames(partners, face, { ideal: 72, room: 660, height: 210, leading: 1.06 });
  const branch = single ? 400 : 300;
  const arch = {
    display: 'flex',
    borderTopLeftRadius: 420,
    borderTopRightRadius: 420,
    border: `2px solid ${tokens.accent}`,
  } as const;
  return (
    <div
      style={{
        ...full,
        justifyContent: 'center',
        paddingTop: 24,
        background: tokens.paper,
        color: tokens.ink,
      }}
    >
      <div style={{ ...arch, width: 840, padding: 12 }}>
        <div
          style={{
            ...arch,
            width: '100%',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'flex-end',
            paddingBottom: 36,
          }}
        >
          <img
            alt=""
            width={branch}
            height={Math.round((branch * CITRUS_VIEW.height) / CITRUS_VIEW.width)}
            style={{ marginBottom: 6, flexShrink: 0 }}
            src={drawing(
              CITRUS_VIEW.width,
              CITRUS_VIEW.height,
              tokens.accent,
              1.3,
              citrus(tokens.accent, tokens.paper),
            )}
          />
          {single ? (
            <div style={{ display: 'flex', alignItems: 'center', fontSize: size }}>
              {partners[0]}
              <div
                style={{ display: 'flex', margin: '0 18px', fontSize: 36, color: tokens.accent }}
              >
                {connector}
              </div>
              {partners[1]}
            </div>
          ) : (
            <Stack art={art} size={size} room={660} leading={1.06} />
          )}
          <div
            style={{
              display: 'flex',
              marginTop: 18,
              fontSize: 32,
              letterSpacing: 4,
              color: tokens.accent,
            }}
          >
            {dotted(art.date)}
          </div>
        </div>
      </div>
    </div>
  );
}

function Letter(art: Art) {
  const { tokens, face, partners } = art;
  const size = fitNames(partners, face, { ideal: 108, room: 800, height: 400, leading: 1.18 });
  return (
    <div style={{ ...full, padding: 30, background: tokens.bg, color: tokens.ink }}>
      <div
        style={{
          display: 'flex',
          position: 'relative',
          width: '100%',
          background: tokens.paper,
          flexDirection: 'column',
          justifyContent: 'flex-end',
          padding: '40px 70px 40px 150px',
        }}
      >
        <div
          style={{
            display: 'flex',
            position: 'absolute',
            top: 0,
            left: 82,
            width: 7,
            height: 570,
            borderLeft: `2px solid ${tokens.accent}`,
            borderRight: `2px solid ${tokens.accent}`,
            opacity: 0.55,
          }}
        />
        <div
          style={{
            display: 'flex',
            position: 'absolute',
            top: 36,
            right: 56,
            fontSize: 34,
            color: tokens.inkMuted,
          }}
        >
          {dotted(art.date)}
        </div>
        <Stack
          art={art}
          size={size}
          room={800}
          leading={1.18}
          align="flex-start"
          color={tokens.accent}
          hyphenGap={0.08}
        />
        <img
          alt=""
          width={330}
          height={52}
          style={{ marginTop: 6, alignSelf: 'flex-end' }}
          src={drawing(
            190,
            30,
            tokens.accent,
            1.2,
            '<path d="M2 20C34 12 62 26 98 18C118 13 136 4 144 10C150 16 134 22 130 16C128 10 152 8 188 12"/>',
          )}
        />
      </div>
    </div>
  );
}

function Ticket(art: Art) {
  const { tokens, face, partners } = art;
  const upper = partners.map((name) => name.toLocaleUpperCase());
  const size = fitNames(upper, face, { ideal: 92, room: 630, height: 450, leading: 1.08 });
  const { day, month, year } = dateParts(art.date);
  const notch = (top: number) => (
    <div
      style={{
        display: 'flex',
        position: 'absolute',
        left: 790,
        top,
        width: 56,
        height: 56,
        borderRadius: 28,
        background: tokens.bg,
      }}
    />
  );
  return (
    <div style={{ ...full, position: 'relative', padding: 60, background: tokens.bg }}>
      <div
        style={{
          display: 'flex',
          width: '100%',
          borderRadius: 20,
          background: tokens.paper,
          color: tokens.ink,
        }}
      >
        <div
          style={{
            display: 'flex',
            width: 758,
            flexDirection: 'column',
            justifyContent: 'center',
            padding: '0 56px',
            borderRight: `3px dashed ${tokens.rule}`,
          }}
        >
          <Stack
            art={art}
            names={upper}
            size={size}
            room={620}
            leading={1.08}
            align="flex-start"
            color={tokens.accent}
          />
        </div>
        <div
          style={{
            display: 'flex',
            width: 322,
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div style={{ display: 'flex', fontSize: 130, lineHeight: 1.05 }}>{day}</div>
          <div style={{ display: 'flex', fontSize: 130, lineHeight: 1.05, color: tokens.accent }}>
            {month}
          </div>
          <div style={{ display: 'flex', marginTop: 14, fontSize: 36, letterSpacing: 8 }}>
            {year}
          </div>
        </div>
      </div>
      {notch(32)}
      {notch(542)}
    </div>
  );
}

function Monogram(art: Art) {
  const { tokens, face, partners } = art;
  const size = fitNames(partners, face, { ideal: 96, room: 760, height: 400, leading: 1.04 });
  const ghost = (letter: string, position: { left?: number; right?: number; top: number }) => (
    <div
      style={{
        display: 'flex',
        position: 'absolute',
        fontSize: 620,
        lineHeight: 1,
        color: tokens.rule,
        opacity: 0.45,
        ...position,
      }}
    >
      {letter}
    </div>
  );
  return (
    <div
      style={{
        ...full,
        position: 'relative',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: tokens.paper,
        color: tokens.ink,
      }}
    >
      {ghost(initial(partners[0]), { left: 20, top: -110 })}
      {ghost(initial(partners[1]), { right: 20, top: 90 })}
      <Stack art={art} size={size} room={760} leading={1.04} />
      <div
        style={{
          display: 'flex',
          marginTop: 28,
          fontSize: 36,
          letterSpacing: 6,
          color: tokens.accent,
        }}
      >
        {dotted(art.date)}
      </div>
    </div>
  );
}

/** The preview is public, so it shows the framed monogram, never the couple's photograph. */
function Photo(art: Art) {
  const { tokens, face, partners } = art;
  const size = fitNames(partners, face, { ideal: 88, room: 540, height: 400, leading: 1.06 });
  return (
    <div style={{ ...full, background: tokens.paper, color: tokens.ink }}>
      <div style={{ display: 'flex', width: 540, padding: 28, background: tokens.accent }}>
        <div
          style={{
            display: 'flex',
            width: '100%',
            alignItems: 'center',
            justifyContent: 'center',
            border: `2px solid ${tokens.rule}`,
            fontSize: 170,
            color: tokens.paper,
          }}
        >
          {initial(partners[0])}
          <div
            style={{
              display: 'flex',
              width: 2,
              height: 150,
              margin: '0 36px',
              background: tokens.paper,
              opacity: 0.7,
              transform: 'rotate(18deg)',
            }}
          />
          {initial(partners[1])}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          width: 660,
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Stack art={art} size={size} room={540} leading={1.06} />
        <div
          style={{
            display: 'flex',
            marginTop: 28,
            padding: '8px 26px',
            borderTop: `1px solid ${tokens.rule}`,
            borderBottom: `1px solid ${tokens.rule}`,
            fontSize: 32,
            letterSpacing: 4,
            color: tokens.inkMuted,
          }}
        >
          {dotted(art.date)}
        </div>
      </div>
    </div>
  );
}

export const LAYOUTS: Record<TemplateKey, (art: Art) => ReactElement> = {
  olive: Olive,
  evening: Evening,
  poster: Poster,
  lemon: Lemon,
  letter: Letter,
  ticket: Ticket,
  monogram: Monogram,
  photo: Photo,
};
