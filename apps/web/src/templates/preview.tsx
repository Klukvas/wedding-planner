import type { ThemeOverrides } from '@wp/core/contracts/site';
import type { CSSProperties } from 'react';
import { TemplateScope, templateLook } from './scope';
import type { CardData, InvitationTemplate } from './types';

/** Width the card is laid out at before scaling: the common phone width. */
const DESIGN_WIDTH = 362;
const DESIGN_HEIGHT = 720;

/** The very card a guest sees, scaled down; for galleries and proposals. */
export function TemplatePreview({
  template,
  data,
  width,
  overrides,
  label,
}: {
  template: InvitationTemplate;
  data: CardData;
  width: number;
  overrides?: ThemeOverrides;
  label: string;
}) {
  const scale = width / DESIGN_WIDTH;
  const look = templateLook(template, overrides);
  return (
    <div
      role="img"
      aria-label={label}
      style={{ width, height: DESIGN_HEIGHT * scale, overflow: 'hidden' }}
    >
      <div
        inert
        style={
          {
            width: DESIGN_WIDTH,
            height: DESIGN_HEIGHT,
            display: 'grid',
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            // Ornaments sized from the window height follow the miniature's own.
            '--screen-h': `${DESIGN_HEIGHT}px`,
          } as CSSProperties
        }
      >
        <TemplateScope look={look} template={template} className="grid grid-cols-1">
          <template.Card data={data} face={look.display} namesAs="p" />
        </TemplateScope>
      </div>
    </div>
  );
}
