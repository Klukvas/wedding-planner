import '@/styles/fonts/marck-script.css';
import '@/styles/fonts/literata.css';
import '@/styles/fonts/caveat.css';
import '@/styles/fonts/piazzolla.css';
import { defineTemplate } from '../define';
import { LetterCard } from './card';
import page from './page.module.css';

export const letter = defineTemplate('letter', 'beside', LetterCard, page);
