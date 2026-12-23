import '@/styles/fonts/noto-serif-display.css';
import '@/styles/fonts/onest.css';
import '@/styles/fonts/playfair-display.css';
import '@/styles/fonts/source-serif-4.css';
import { defineTemplate } from '../define';
import { PosterCard } from './card';

export const poster = defineTemplate('poster', 'split', PosterCard);
