'use client';

// Developer-only: the cabinet frame with every section, over the sample home screen of
// design/directions/direction-1, to compare finish. Sample data stays here.
import { Check, Eye, Send } from 'lucide-react';
import { CabinetShell } from '@/components/shell/cabinet-shell';
import { Button, TextLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { Meter } from '@/components/ui/meter';
import { SectionHeading } from '@/components/ui/page-header';
import { WEDDING_NAV } from '@/lib/nav';

const todo = [
  ['done', 'Дата, місто та події', '3 події, поясний час Києва'],
  ['done', 'Список гостей', '150 гостей у 62 родинах'],
  ['now', 'Надіслати запрошення', 'Ще 7 родин не отримали посилання', 'Надіслати'],
  ['now', 'Розсадити гостей', '18 гостей без місця', 'Відкрити залу'],
  ['later', 'Меню для кухні', 'Після 1 травня, коли всі відповідять'],
] as const;

export function FrameDemo({ brandName }: { brandName: string }) {
  const items = WEDDING_NAV.map(({ key, tab, foot }) => ({
    key,
    tab,
    foot,
    // Only the current page exists; the rest point back at it.
    href: key === 'overview' ? '/dev/ui/frame' : `/dev/ui/frame?section=${key}`,
  }));
  return (
    <CabinetShell
      brandName={brandName}
      items={items}
      user={{
        name: 'Соломія Ковальчук',
        email: 'solomiia@example.test',
        emailVerified: true,
        hasStudio: false,
      }}
      identity={{
        title: 'Соломія і Данило',
        subtitle: '12 червня 2027',
        names: ['Соломія', 'Данило'],
        href: '/dev/ui/frame',
      }}
    >
      <header className="mb-5 flex items-end justify-between gap-6 border-b border-line-strong pb-4 md:mb-8 md:pb-6">
        <div>
          <p className="mb-2 text-text-muted tabular-nums">12 червня 2027, субота · Львів</p>
          <h1 className="font-display text-display-xl-mobile lining-nums md:text-display-xl">
            До весілля 171 день
          </h1>
        </div>
        <div className="hidden gap-2 md:flex">
          <Button icon={Eye}>Переглянути запрошення</Button>
          <Button variant="primary" icon={Send}>
            Надіслати
          </Button>
        </div>
      </header>
      <div className="grid max-w-280 gap-8 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-14">
        <section>
          <SectionHeading title="Що залишилось" aside="2 з 5 зроблено" />
          <ol>
            {todo.map(([state, title, detail, action]) => (
              <li
                key={title}
                className="flex min-h-16 items-center gap-4 border-b border-line py-2.5"
              >
                <span
                  className={cx(
                    'flex size-5 shrink-0 items-center justify-center rounded-full border',
                    state === 'done' && 'border-accent bg-accent text-text-on-ink',
                    state === 'now' && 'border-2 border-text',
                    state === 'later' && 'border-control',
                  )}
                >
                  {state === 'done' ? <Check size={14} aria-hidden="true" /> : null}
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className={cx(
                      'text-body-touch',
                      state === 'done' ? 'text-text-muted' : 'font-medium',
                    )}
                  >
                    {title}
                  </p>
                  <p className="text-small text-text-muted">{detail}</p>
                </div>
                {action ? (
                  <Button size="sm" variant={action === 'Надіслати' ? 'primary' : 'secondary'}>
                    {action}
                  </Button>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
        <aside>
          <SectionHeading title="Відповіді" aside={<TextLink href="/dev/ui">Усі гості</TextLink>} />
          {(
            [
              ['Церемонія', 96, 8, 150],
              ['Вечеря', 104, 6, 150],
              ['Другий день', 31, 5, 40],
            ] as const
          ).map(([name, yes, no, total]) => (
            <div key={name} className="border-t border-line py-3">
              <div className="mb-2 flex justify-between">
                <b className="font-medium">{name}</b>
                <span className="tabular-nums">
                  {yes} з {total}
                </span>
              </div>
              <Meter yes={yes} no={no} total={total} />
              <p className="mt-1.5 text-caption text-text-muted tabular-nums">
                {no} не зможуть, {total - yes - no} ще не відповіли
              </p>
            </div>
          ))}
        </aside>
      </div>
    </CabinetShell>
  );
}
