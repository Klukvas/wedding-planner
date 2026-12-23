import '@/styles/fonts/tenor-sans.css';
import '@/styles/fonts/old-standard-tt.css';
import '@/styles/fonts/poiret-one.css';
import '@/styles/fonts/alegreya.css';
import { defineTemplate } from '../define';
import { TicketCard } from './card';
import page from './page.module.css';

export const ticket = defineTemplate('ticket', 'banner', TicketCard, page);
