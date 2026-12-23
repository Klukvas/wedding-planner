import { DEFAULT_TEMPLATE, type TemplateKey } from '@wp/core/contracts/site';
import { evening } from './evening';
import { olive } from './olive';
import type { InvitationTemplate } from './types';

export const TEMPLATES: Partial<Record<TemplateKey, InvitationTemplate>> = { olive, evening };

export const availableTemplates = (): InvitationTemplate[] => Object.values(TEMPLATES);

export const getTemplate = (key: TemplateKey | undefined): InvitationTemplate =>
  TEMPLATES[key ?? DEFAULT_TEMPLATE] ?? TEMPLATES[DEFAULT_TEMPLATE]!;
