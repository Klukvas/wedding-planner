'use client';

/**
 * The last card of the invitation row: the visitor's own invitation, filling in while they type.
 * The endless row shows copies of it; they share the values through the provider, so a copy at
 * the seam looks exactly like the card. Only the real card is a form.
 */
import type { Locale } from '@wp/config/locales';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { OliveBranch } from '@/components/botanical/olive-branch';
import { buttonClass } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
// Relative: the home page is tested without the app's path alias.
import { DateField } from '../ui/date-time';
import { Input } from '../ui/input';
import { longDate } from '../../lib/format';
import { NAME_MAX, readStart, writeStart, type StartWedding } from '../../lib/start-wedding';
import css from './own-card.module.css';

export interface OwnWords {
  title: string;
  first: string;
  second: string;
  date: string;
  action: string;
  form: string;
  and: string;
  line: string;
}

const EMPTY: StartWedding = { partner1: '', partner2: '', date: '' };

type Shared = [StartWedding, (patch: Partial<StartWedding>) => void];
const Values = createContext<Shared>([EMPTY, () => {}]);

/** Set by the slider around its copies. A provider makes no element, so the row stays flat. */
export const InCopy = createContext(false);

export function OwnCardProvider({ children }: { children: ReactNode }) {
  const [values, setValues] = useState(EMPTY);
  // After mount, not in the initialiser: the server has no storage and the first render must
  // match it. Someone back from sign-up with the back button finds what they typed.
  useEffect(() => {
    const stored = readStart();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- storage exists only here
    if (stored) setValues(stored);
  }, []);
  const set = (patch: Partial<StartWedding>) => setValues((current) => ({ ...current, ...patch }));
  return <Values.Provider value={[values, set]}>{children}</Values.Provider>;
}

/** A name is never broken inside a word if it can help it: the longest one sets the size. */
const sizeFor = (names: string[]) => {
  const longest = Math.max(...names.flatMap((n) => n.split(/[\s-]/).map((w) => w.length)));
  if (longest > 13) return 'text-display-s';
  if (longest > 9) return 'text-display-m';
  return 'text-display-l';
};

function Preview({
  values,
  locale,
  words,
}: {
  values: StartWedding;
  locale: Locale;
  words: OwnWords;
}) {
  const first = values.partner1.trim();
  const second = values.partner2.trim();
  const size = sizeFor([first || words.first, second || words.second]);
  const muted = (filled: string) => (filled ? undefined : 'text-text-muted');
  // The fields already say the names; reading them twice helps nobody.
  return (
    <div aria-hidden="true" className={css.preview}>
      <OliveBranch
        width={200}
        height={72}
        leaves={9}
        fruits={2}
        seed={7}
        scale={1.7}
        className="mb-3 w-24 text-accent"
      />
      <p className={cx(css.name, size, muted(first))}>{first || words.first}</p>
      <p className="font-display text-display-s text-text-muted italic">{words.and}</p>
      <p className={cx(css.name, size, muted(second))}>{second || words.second}</p>
      <p className="mt-2 text-caption tracking-[0.14em] text-text-muted uppercase">{words.line}</p>
      <p className={cx('mt-2 font-display text-display-s', muted(values.date))}>
        {values.date ? longDate(values.date, locale) : words.date}
      </p>
    </div>
  );
}

const action = cx(buttonClass({ variant: 'primary', size: 'lg', block: true }), css.action);

/** The real form. Typed fields have no `name`, so no browser ever puts them in an address. */
function Form({ locale, words }: { locale: Locale; words: OwnWords }) {
  const [values, set] = useContext(Values);
  const id = useId();
  return (
    <form
      action="/register"
      method="get"
      aria-label={words.form}
      className={css.card}
      // Stores and lets the native navigation go on; without the script it just signs up.
      onSubmit={() => writeStart(values)}
    >
      <Preview values={values} locale={locale} words={words} />
      <input type="hidden" name="role" value="couple" />
      <input type="hidden" name="new" value="1" />
      <div className={css.fields}>
        <label htmlFor={`${id}-1`} className={css.label}>
          {words.first}
        </label>
        <Input
          id={`${id}-1`}
          value={values.partner1}
          onChange={(e) => set({ partner1: e.target.value })}
          maxLength={NAME_MAX}
          autoCapitalize="words"
          autoComplete="off"
        />
        <label htmlFor={`${id}-2`} className={css.label}>
          {words.second}
        </label>
        <Input
          id={`${id}-2`}
          value={values.partner2}
          onChange={(e) => set({ partner2: e.target.value })}
          maxLength={NAME_MAX}
          autoCapitalize="words"
          autoComplete="off"
        />
        <label htmlFor={`${id}-3`} className={css.label}>
          {words.date}
        </label>
        <DateField
          id={`${id}-3`}
          value={values.date}
          onChange={(e) => set({ date: e.target.value })}
        />
        <button type="submit" className={action}>
          {words.action}
        </button>
      </div>
    </form>
  );
}

/** A copy: the same boxes and pixels, nothing to submit, focus or name. The loop makes it inert. */
function Copy({ locale, words }: { locale: Locale; words: OwnWords }) {
  const [values] = useContext(Values);
  const still = { readOnly: true, tabIndex: -1 } as const;
  return (
    <div className={cx(css.card, css.copy)}>
      <Preview values={values} locale={locale} words={words} />
      <div className={css.fields}>
        <span className={css.label}>{words.first}</span>
        <Input value={values.partner1} {...still} />
        <span className={css.label}>{words.second}</span>
        <Input value={values.partner2} {...still} />
        <span className={css.label}>{words.date}</span>
        <DateField value={values.date} {...still} />
        <button type="button" tabIndex={-1} className={action}>
          {words.action}
        </button>
      </div>
    </div>
  );
}

/** One `<li>` of the row, shaped like the invitation shots next to it. */
export function OwnCard({
  locale,
  words,
  ratio,
}: {
  locale: Locale;
  words: OwnWords;
  /** Width over height of the invitation shots. */
  ratio: number;
}) {
  const copy = useContext(InCopy);
  return (
    <li>
      <figure>
        <div className={css.sheet} style={{ '--ratio': ratio } as CSSProperties}>
          {copy ? <Copy locale={locale} words={words} /> : <Form locale={locale} words={words} />}
        </div>
        <figcaption className="mt-3 font-display text-display-s">{words.title}</figcaption>
      </figure>
    </li>
  );
}
