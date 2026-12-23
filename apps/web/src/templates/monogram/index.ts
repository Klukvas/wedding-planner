import '@/styles/fonts/playfair-display.css';
import '@/styles/fonts/source-serif-4.css';
import '@/styles/fonts/eb-garamond.css';
import { defineTemplate } from '../define';
import { MonogramCard } from './card';
import page from './page.module.css';

export const monogram = defineTemplate('monogram', 'split', MonogramCard, page);
