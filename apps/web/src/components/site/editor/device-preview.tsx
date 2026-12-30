'use client';

import type { Locale } from '@wp/config/locales';
import type { SiteEditorDto } from '@wp/core/contracts/site';
import { createTranslator } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Envelope } from '@/components/invitation/envelope';
import { InvitationBody } from '@/components/invitation/invitation-body';
import css from '@/components/invitation/invitation.module.css';
import { longInEnvelope, partnersStyle } from '@/templates/names';
import { dayMonth, nameList } from '@/components/invitation/text';
import type { Translate } from '@/components/invitation/translator';
import { getTemplate } from '@/templates/registry';
import { TemplateScope, templateLook } from '@/templates/scope';
import { sectionLabels } from '../labels';
import { previewCard, previewSite } from './preview-model';

export type Device = 'phone' | 'desktop';

const SCREENS: Record<Device, { width: number; height: number }> = {
  phone: { width: 390, height: 760 },
  desktop: { width: 1280, height: 800 },
};

/** The guest dictionaries of every language, so the preview can switch without a reload. */
export type PreviewMessages = Record<
  Locale,
  { invitation: object; site: object; policyUrl?: string }
>;

export function translators(messages: PreviewMessages, locale: Locale) {
  const make = (namespace: 'invitation' | 'site') =>
    createTranslator({
      locale,
      messages: messages[locale] as unknown as Record<string, never>,
      namespace: namespace as never,
    }) as unknown as Translate;
  return { t: make('invitation'), st: make('site') };
}

export function DevicePreview({
  view,
  locale,
  device,
  messages,
  brandName,
  envelope,
  onEnvelopeGone,
  label,
}: {
  view: SiteEditorDto;
  locale: Locale;
  device: Device;
  messages: PreviewMessages;
  brandName: string;
  /** A new number replays the envelope; zero shows none. */
  envelope: number;
  onEnvelopeGone?: () => void;
  label: string;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const size = SCREENS[device];

  useEffect(() => {
    const element = holder.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setRoom({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (envelope) screen.current?.scrollTo({ top: 0 });
  }, [envelope]);

  const { t, st } = useMemo(() => translators(messages, locale), [messages, locale]);
  const template = getTemplate(view.templateKey);
  const site = previewSite(view);
  const look = templateLook(template, site.tokens);
  const card = previewCard(view, locale, t);
  const scale = Math.min(1, room.width / size.width, room.height / size.height) || 0;
  const { wedding } = view;
  const initial = (name: string) => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase();

  return (
    <div ref={holder} className="flex h-full min-h-0 w-full items-start justify-center">
      <div
        className="overflow-hidden border border-line-strong bg-surface shadow-lift"
        style={{
          width: size.width * scale + 2,
          height: size.height * scale + 2,
          borderRadius: device === 'phone' ? 28 * scale : 6,
          visibility: scale ? 'visible' : 'hidden',
        }}
      >
        <div
          ref={screen}
          role="region"
          data-preview-screen
          aria-label={label}
          tabIndex={0}
          className="overflow-x-hidden overflow-y-auto overscroll-contain"
          style={
            {
              width: size.width,
              height: size.height,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
              '--screen-h': `${size.height}px`,
            } as CSSProperties
          }
        >
          <TemplateScope
            look={look}
            template={template}
            className={css.page}
            style={{ minHeight: size.height }}
          >
            {envelope ? (
              <div
                data-long-names={longInEnvelope(wedding.partner1Name, wedding.partner2Name)}
                style={partnersStyle([wedding.partner1Name, wedding.partner2Name], look.display)}
                onAnimationEnd={(event) => {
                  if ((event.target as HTMLElement).hasAttribute('data-envelope')) {
                    onEnvelopeGone?.();
                  }
                }}
              >
                <Envelope
                  key={envelope}
                  preview
                  householdPublicId="preview"
                  initials={[initial(wedding.partner1Name), initial(wedding.partner2Name)]}
                  names={t('names', {
                    first: wedding.partner1Name,
                    second: wedding.partner2Name,
                  })}
                  labels={{ open: t('envelope.open'), skip: t('envelope.skip') }}
                />
              </div>
            ) : null}
            {/* A picture of the page: links and buttons in it do nothing. */}
            <div inert className={css.main} lang={locale}>
              <InvitationBody
                template={template}
                look={look}
                card={card}
                locale={locale}
                fallback={wedding.defaultLocale}
                wedding={wedding}
                pageUrl=""
                events={view.events}
                site={site}
                policyUrl={messages[locale].policyUrl}
                household={
                  view.sampleGuests.length ? nameList(view.sampleGuests, locale) : t('card.guests')
                }
                reply={
                  <section className={css.reply}>
                    <span className={css.primary}>{t('reply.cta')}</span>
                    {wedding.deadline ? (
                      <p className={css.deadline}>
                        {t('reply.deadline', { date: dayMonth(wedding.deadline, locale) })}
                      </p>
                    ) : null}
                  </section>
                }
                calendar={false}
                t={t}
                st={st}
                brandName={brandName}
                sectionLabels={sectionLabels(st)}
              />
            </div>
          </TemplateScope>
        </div>
      </div>
    </div>
  );
}
