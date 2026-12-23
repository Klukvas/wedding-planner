import { DEFAULT_TEMPLATE, TEMPLATE_KEYS, type TemplateKey } from '@wp/core/contracts/site';
import { evening } from './evening';
import { lemon } from './lemon';
import { letter } from './letter';
import { monogram } from './monogram';
import { olive } from './olive';
import { photo } from './photo';
import { poster } from './poster';
import { ticket } from './ticket';
import type { InvitationTemplate } from './types';

export const TEMPLATES: Readonly<Record<TemplateKey, InvitationTemplate>> = {
  olive,
  evening,
  poster,
  lemon,
  letter,
  ticket,
  monogram,
  photo,
};

export const availableTemplates = (): InvitationTemplate[] =>
  TEMPLATE_KEYS.map((key) => TEMPLATES[key]);

export const getTemplate = (key: TemplateKey | undefined): InvitationTemplate =>
  TEMPLATES[key ?? DEFAULT_TEMPLATE] ?? TEMPLATES[DEFAULT_TEMPLATE];
