import '@/styles/fonts/yeseva-one.css';
import '@/styles/fonts/noto-serif-display.css';
import '@/styles/fonts/forum.css';
import '@/styles/fonts/lora.css';
import { defineTemplate } from '../define';
import { LemonCard } from './card';
import page from './page.module.css';

export const lemon = defineTemplate('lemon', 'beside', LemonCard, page);
