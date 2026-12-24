import '@/styles/fonts/forum.css';
import '@/styles/fonts/lora.css';
import '@/styles/fonts/eb-garamond.css';
import { defineTemplate } from '../define';
import { PhotoCard } from './card';
import page from './page.module.css';

export const photo = defineTemplate('photo', 'split', PhotoCard, page);
