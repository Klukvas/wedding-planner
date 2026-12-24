import '@/styles/fonts/eb-garamond.css';
import '@/styles/fonts/great-vibes.css';
import '@/styles/fonts/forum.css';
import '@/styles/fonts/lora.css';
import { defineTemplate } from '../define';
import { OliveCard } from './card';
import page from './page.module.css';

export const olive = defineTemplate('olive', 'beside', OliveCard, page);
