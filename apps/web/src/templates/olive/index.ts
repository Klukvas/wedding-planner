import '@/styles/fonts/eb-garamond.css';
import '@/styles/fonts/great-vibes.css';
import type { InvitationTemplate } from '../types';
import { OliveCard } from './card';

export const olive: InvitationTemplate = {
  key: 'olive',
  tokens: {
    bg: '#e7e1d2',
    paper: '#faf7ef',
    ink: '#22201c',
    inkMuted: '#46423a',
    accent: '#47573b',
    rule: '#b9b09a',
  },
  fontPair: 1,
  fontPairs: [1, 6],
  ornament: 'olive',
  photoSlots: [],
  layout: 'beside',
  Card: OliveCard,
};
