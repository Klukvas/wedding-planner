/** Building blocks the public pages share: headings, ruled lists, questions, the closing call. */
import { Plus } from 'lucide-react';
import type { StaticImageData } from 'next/image';
import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import branchFile from './closing-branch.svg';
import css from './landing.module.css';

// Next types SVG imports loosely; the static image loader gives a hashed URL and the size.
const branch = branchFile as StaticImageData;

export const H2 = ({ id, children }: { id?: string; children: ReactNode }) => (
  <h2 id={id} className="font-display text-marketing-h2-mobile md:text-marketing-h2">
    {children}
  </h2>
);

export const Lead = ({ className, children }: { className?: string; children: ReactNode }) => (
  <p
    className={cx(
      'font-display text-wordmark leading-7 text-text-secondary md:text-display-s md:leading-8',
      className,
    )}
  >
    {children}
  </p>
);

export function Section({
  id,
  labelledBy,
  tone = 'plain',
  className,
  children,
}: {
  id?: string;
  labelledBy?: string;
  tone?: 'plain' | 'sunken';
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={labelledBy}
      className={cx(
        'border-t border-line-strong py-14 md:py-22',
        tone === 'sunken' && 'bg-surface-sunken',
        className,
      )}
    >
      <div className={css.wrap}>{children}</div>
    </section>
  );
}

export interface Term {
  key: string;
  term: string;
  text: string;
  /** A short note under the term, e.g. that it belongs to the paid plan. */
  mark?: string;
}

/** Terms and explanations on hairlines, the way a printed programme sets them. */
export function TermList({ items, className }: { items: readonly Term[]; className?: string }) {
  return (
    <dl className={cx('border-t border-line-strong', className)}>
      {items.map((item) => (
        <div
          key={item.key}
          className="grid gap-x-6 gap-y-1 border-b border-line-strong py-4 md:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]"
        >
          <dt className="font-display text-display-s">
            {item.term}
            {item.mark ? (
              <span className="mt-1 block font-ui text-caption text-text-muted">{item.mark}</span>
            ) : null}
          </dt>
          <dd className="text-body-touch text-text-secondary">{item.text}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Faq({
  id,
  title,
  items,
}: {
  id: string;
  title: string;
  items: readonly { key: string; q: string; a: string }[];
}) {
  return (
    <Section labelledBy={id}>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-20">
        <H2 id={id}>{title}</H2>
        <div className="border-t border-line-strong">
          {items.map((item) => (
            <details key={item.key} className="group border-b border-line-strong">
              <summary className="flex min-h-14 list-none items-center justify-between gap-4 py-3 text-body-touch font-medium [&::-webkit-details-marker]:hidden">
                {item.q}
                <Plus
                  size={18}
                  aria-hidden="true"
                  className="transition-transform duration-(--duration-standard) ease-spring-standard group-open:rotate-45"
                />
              </summary>
              <p className="max-w-2xl pb-5 text-body-touch text-text-secondary">{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </Section>
  );
}

export function Closing({ title, href, action }: { title: string; href: string; action: string }) {
  return (
    <Section className="text-center">
      <div className="grid justify-items-center gap-6">
        {/* The olive branch as a file (test/landing-branch.test.ts draws it), out of the HTML. Its
            view box runs 20 units past the 420 the box holds, where the last leaf reaches. */}
        <div className="w-full max-w-72 md:max-w-105">
          {/* eslint-disable-next-line @next/next/no-img-element -- a static vector, already sized */}
          <img
            src={branch.src}
            width={branch.width}
            height={branch.height}
            alt=""
            loading="lazy"
            decoding="async"
            className="block h-auto w-[calc(100%*22/21)] max-w-none"
          />
        </div>
        <H2>{title}</H2>
        <ButtonLink href={href} variant="primary" size="lg">
          {action}
        </ButtonLink>
      </div>
    </Section>
  );
}
