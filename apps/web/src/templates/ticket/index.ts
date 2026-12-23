import '@/styles/fonts/tenor-sans.css';
import '@/styles/fonts/old-standard-tt.css';
import '@/styles/fonts/poiret-one.css';
import '@/styles/fonts/alegreya.css';
import { defineTemplate } from '../define';
import { TicketCard } from './card';

export const ticket = defineTemplate('ticket', 'split', TicketCard);
