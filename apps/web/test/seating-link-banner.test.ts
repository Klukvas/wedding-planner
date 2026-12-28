import { Children, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import en from '../../../messages/en/seating.json';
import pl from '../../../messages/pl/seating.json';
import uk from '../../../messages/uk/seating.json';
import { LinkBanner } from '../src/components/seating/link-banner.js';

let messages = en.link;
vi.mock('next-intl', () => ({
  useTranslations: () => (key: keyof typeof messages) => messages[key],
}));

it.each([uk, pl, en])(
  'offers only native navigation for both sign-in states (case %#)',
  (locale) => {
    messages = locale.link;
    for (const [link, href, label] of [
      ['wrong_account', '/app', messages.openAccount],
      ['signed_out', '/login', messages.signIn],
    ] as const) {
      const banner = LinkBanner({ link })!;
      const html = renderToStaticMarkup(banner);
      expect(html).toContain('role="status"');
      expect(html).toContain(messages[link]);
      expect(html).toContain(`>${label}</a>`);
      expect(html).not.toContain('<button');

      // Static HTML omits React handlers. Check the props too so a stale banner cannot send a request.
      const children = Children.toArray(banner.props.children);
      const anchor = children.find((child) => isValidElement(child) && child.type === 'a');
      expect(anchor).toMatchObject({ props: { href, target: '_blank', rel: 'noopener' } });
      for (const element of [banner, anchor]) {
        if (isValidElement<object>(element)) {
          expect(Object.keys(element.props).filter((key) => key.startsWith('on'))).toEqual([]);
        }
      }
    }
  },
);
