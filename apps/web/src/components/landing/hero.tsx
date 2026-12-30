import type { Locale } from '@wp/config/locales';
import { getTranslations } from 'next-intl/server';
import { ButtonLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import css from './hero.module.css';
import landing from './landing.module.css';
import { Screen } from './screen';
import { SHOTS } from './shots';

/** The two sides of the envelope share a viewBox. Only the paper between them moves. */
function Envelope({ locale, alt }: { locale: Locale; alt: string }) {
  return (
    <div className={css.envelope}>
      <svg viewBox="0 0 640 700" aria-hidden="true">
        <path fill="var(--open-flap)" d="M0 322 320 80 640 322Z" />
        <path fill="var(--inside)" d="M0 320H640V700H0Z" />
      </svg>
      <Screen
        shot={SHOTS[locale].cards.letter}
        alt={alt}
        frame="card"
        className={css.letter}
        priority
      />
      <svg viewBox="0 0 640 700" aria-hidden="true" className={css.front}>
        <path fill="var(--burgundy)" d="M0 320 320 555 640 320V700H0Z" />
        <path fill="var(--lower-flap)" d="M0 770 290 528Q320 507 350 528L640 770Z" />
      </svg>
    </div>
  );
}

export async function Hero({ locale }: { locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'landing' });
  return (
    <section aria-labelledby="hero-title" className={cx(css.ground, 'overflow-hidden')}>
      <div className={cx(landing.wrap, css.layout)}>
        <div className={css.copy}>
          <h1 id="hero-title" className={cx(css.title, 'font-display')}>
            {t('hero.title')}
          </h1>
          <p className={css.lead}>{t('hero.lead')}</p>
          <div className={css.actions}>
            <ButtonLink href="/register" variant="primary" size="guest" className={css.start}>
              {t('start')}
            </ButtonLink>
            <ButtonLink href="#invitations" size="guest" className={css.see}>
              {t('hero.seeInvitations')}
            </ButtonLink>
          </div>
          <p className="mt-3 text-small text-text-muted">{t('hero.fine')}</p>
        </div>
        <Envelope locale={locale} alt={t('hero.letterAlt')} />
      </div>
    </section>
  );
}
