import '@/styles/fonts/oranienbaum.css';
import '@/styles/fonts/spectral.css';
import '@/styles/fonts/bad-script.css';
import '@/styles/fonts/vollkorn.css';
import { defineTemplate } from '../define';
import { EveningCard } from './card';
import page from './page.module.css';

export const evening = defineTemplate('evening', 'split', EveningCard, page);
