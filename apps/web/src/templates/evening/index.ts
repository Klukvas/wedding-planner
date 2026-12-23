import '@/styles/fonts/oranienbaum.css';
import '@/styles/fonts/spectral.css';
import type { InvitationTemplate } from '../types';
import { EveningCard } from './card';

export const evening: InvitationTemplate = {
  key: 'evening',
  tokens: {
    bg: '#1d2731',
    paper: '#1d2731',
    ink: '#ede6d4',
    inkMuted: '#c9c3b4',
    accent: '#cbbf9f',
    rule: '#5b6570',
  },
  fontPair: 2,
  fontPairs: [2],
  ornament: 'umbel',
  photoSlots: [],
  layout: 'split',
  Card: EveningCard,
};
