import guestsAvif from './guests.avif';
import guestsWebp from './guests.webp';
import guestsPhoneAvif from './guests-phone.avif';
import guestsPhoneWebp from './guests-phone.webp';
import studioAvif from './studio.avif';
import studioWebp from './studio.webp';
import studioPhoneAvif from './studio-phone.avif';
import studioPhoneWebp from './studio-phone.webp';
import letterAvif from './letter.avif';
import letterWebp from './letter.webp';
import oliveCardAvif from './card-olive.avif';
import oliveCardWebp from './card-olive.webp';
import eveningCardAvif from './card-evening.avif';
import eveningCardWebp from './card-evening.webp';
import posterCardAvif from './card-poster.avif';
import posterCardWebp from './card-poster.webp';
import lemonCardAvif from './card-lemon.avif';
import lemonCardWebp from './card-lemon.webp';
import letterCardAvif from './card-letter.avif';
import letterCardWebp from './card-letter.webp';
import ticketCardAvif from './card-ticket.avif';
import ticketCardWebp from './card-ticket.webp';
import monogramCardAvif from './card-monogram.avif';
import monogramCardWebp from './card-monogram.webp';
import photoCardAvif from './card-photo.avif';
import photoCardWebp from './card-photo.webp';

export const shots = {
  guests: { avif: guestsAvif, webp: guestsWebp },
  guestsPhone: { avif: guestsPhoneAvif, webp: guestsPhoneWebp },
  studio: { avif: studioAvif, webp: studioWebp },
  studioPhone: { avif: studioPhoneAvif, webp: studioPhoneWebp },
  // The sheet in the home page's envelope: the letter template on white paper, apart from
  // cards.letter, which the slider shows with the template's own paper.
  letter: { avif: letterAvif, webp: letterWebp },
  cards: {
    olive: { avif: oliveCardAvif, webp: oliveCardWebp },
    evening: { avif: eveningCardAvif, webp: eveningCardWebp },
    poster: { avif: posterCardAvif, webp: posterCardWebp },
    lemon: { avif: lemonCardAvif, webp: lemonCardWebp },
    letter: { avif: letterCardAvif, webp: letterCardWebp },
    ticket: { avif: ticketCardAvif, webp: ticketCardWebp },
    monogram: { avif: monogramCardAvif, webp: monogramCardWebp },
    photo: { avif: photoCardAvif, webp: photoCardWebp },
  },
};
