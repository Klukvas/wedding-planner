import css from './guest-privacy.module.css';
import type { Translate } from './translator';

export function GuestPrivacy({ t, policyUrl }: { t: Translate; policyUrl?: string }) {
  return (
    <div className={css.notice}>
      <p>{t('guestDataSource')}</p>
      {policyUrl ? (
        <a href={policyUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          {t('privacyPolicy')}
        </a>
      ) : null}
    </div>
  );
}
