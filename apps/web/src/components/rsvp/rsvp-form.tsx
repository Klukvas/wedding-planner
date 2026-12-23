'use client';

import type { Locale } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { UserPlus, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api/client';
import { PersonalLink, type PersonalLinkLabels } from '../invitation/personal-link';
import { SummaryList } from '../invitation/summary-list';
import { dayMonth, nameList, shortNames } from '../invitation/text';
import { Button } from '../ui/button';
import { cx } from '../ui/cx';
import { controlClass, controlHeight } from '../ui/field';
import { Notice } from '../ui/inline-error';
import { DietarySection, StoredNote } from './dietary-section';
import { EventBlock, NativeSelect } from './event-block';
import { Need } from './extras';
import {
  formFromView,
  hasAnyAnswer,
  mergeForms,
  newCompanion,
  toRequest,
  type Answer,
  type Form,
  type Person,
} from './form-state';
import { summarize } from './summary';

const AGES = ['adult', 'teen', 'child', 'infant'] as const;
const TIMEOUT_MS = 20_000;

/** randomUUID needs a secure context; a phone on a local address has none. */
const newKey = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

type Problem =
  { kind: 'error'; text: string } | { kind: 'conflict'; names: string[] } | { kind: 'withdrawn' };

export function RsvpForm({
  initial,
  locale,
  titles: titleList,
  header,
  personalLinkLabels,
}: {
  initial: GuestViewDto;
  locale: Locale;
  /** Event id and its title in the page language. */
  titles: readonly (readonly [string, string])[];
  /** The couple's names and date, rendered on the server. */
  header: ReactNode;
  personalLinkLabels: PersonalLinkLabels;
}) {
  const t = useTranslations('rsvp');
  const errors = useTranslations('errors');
  const [view, setView] = useState(initial);
  const [base, setBase] = useState<Form>(() => formFromView(initial));
  const [form, setForm] = useState<Form>(base);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [nameError, setNameError] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const thanks = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);

  const publicId = view.publicId;
  const titles = new Map(titleList);
  const eventIds = view.events.map((e) => e.id);
  const fallback = view.wedding.defaultLocale;
  const names = shortNames(form.people.map((p) => ({ ...p, id: p.key })));
  const personName = (person: Person) => names.get(person.key) || t('companion.title');
  const companions = form.people.filter((p) => p.id === null);
  const canAdd = view.plusOnes.remaining > companions.length;
  const closed = view.answers !== 'open';

  useEffect(() => {
    if (done) thanks.current?.focus();
  }, [done]);

  /** Takes a newer state from the server without losing what was typed here. */
  const adopt = (next: GuestViewDto) => {
    const theirs = formFromView(next);
    const merged = mergeForms(base, form, theirs, next.plusOnes.remaining);
    setView(next);
    setBase(theirs);
    setForm(merged.form);
    return merged.changedByOthers;
  };

  const reload = async () => adopt(await api<GuestViewDto>(`/guest/${publicId}`));

  const fail = async (error: unknown) => {
    const code = error instanceof ApiError ? error.code : 'network';
    // The cookie now stands for something else: only a freshly rendered page can say what.
    if (['link_revoked', 'unauthenticated', 'household_mismatch', 'csrf_failed'].includes(code)) {
      window.location.reload();
      return;
    }
    if (code === 'stale_version') {
      try {
        setProblem({ kind: 'conflict', names: await reload() });
        return;
      } catch (again) {
        await fail(again);
        return;
      }
    }
    if (code === 'deadline_passed') setView({ ...view, answers: 'contact_couple' });
    if (code === 'plus_one_limit') await reload().catch(() => undefined);
    setProblem({ kind: 'error', text: `${errors(code)} ${t('kept')}` });
  };

  const showProblem = () => requestAnimationFrame(() => alert.current?.focus());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (form.people.some((p) => p.id === null && !p.firstName.trim())) {
      setNameError(true);
      setProblem({ kind: 'error', text: t('companion.nameRequired') });
      showProblem();
      return;
    }
    if (eventIds.length > 0 && !hasAnyAnswer(form)) {
      setProblem({ kind: 'error', text: t('nothing') });
      showProblem();
      return;
    }
    const request = toRequest(form, view, locale);
    const body = JSON.stringify(request);
    // A retry of the same reply reuses the key, so it is applied only once.
    if (attempt.current?.body !== body) attempt.current = { body, key: newKey() };
    setBusy(true);
    setProblem(null);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const next = await api<GuestViewDto>(`/guest/${publicId}/rsvp`, {
        method: 'PUT',
        body: { ...request, idempotencyKey: attempt.current.key },
        guest: publicId,
        signal: abort.signal,
      });
      const saved = formFromView(next);
      attempt.current = null;
      setView(next);
      setBase(saved);
      // Text that was not sent for lack of consent is not kept around either.
      setForm(saved);
      setDone(true);
      window.scrollTo(0, 0);
    } catch (error) {
      await fail(error);
      showProblem();
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  };

  const withdraw = async (guestId: string) => {
    setWithdrawing(guestId);
    setProblem(null);
    try {
      const next = await api<GuestViewDto>(`/guest/${publicId}/dietary/withdraw`, {
        method: 'POST',
        body: {
          householdPublicId: view.householdPublicId,
          householdVersion: view.householdVersion,
          guestId,
        },
        guest: publicId,
      });
      adopt(next);
      setProblem({ kind: 'withdrawn' });
      showProblem();
    } catch (error) {
      await fail(error);
      showProblem();
    } finally {
      setWithdrawing(null);
    }
  };

  const patch = (key: string, change: (person: Person) => Partial<Person>) =>
    setForm((current) => ({
      ...current,
      people: current.people.map((p) => (p.key === key ? { ...p, ...change(p) } : p)),
    }));

  const answer = (eventId: string, key: string, value: Partial<Answer>) => {
    setProblem(null);
    patch(key, (p) => ({
      answers: {
        ...p.answers,
        [eventId]: { ...(p.answers[eventId] ?? { status: null, dish: '' }), ...value },
      },
    }));
  };

  const alerts = (
    <div ref={alert} tabIndex={-1} role="alert" className="outline-none empty:hidden">
      {problem?.kind === 'error' ? <Notice tone="danger">{problem.text}</Notice> : null}
      {problem?.kind === 'withdrawn' ? <Notice tone="ok">{t('dietary.withdrawn')}</Notice> : null}
      {problem?.kind === 'conflict' ? (
        <Notice tone="warn">
          <strong className="block font-medium">{t('conflict.title')}</strong>
          {t('conflict.body')}
          {problem.names.length
            ? ` ${t('conflict.changed', { names: nameList(problem.names, locale) })}`
            : ''}
        </Notice>
      ) : null}
    </div>
  );

  const summaryOf = () => {
    const summary = summarize(eventIds, view.guests);
    return (
      <>
        <SummaryList
          className="grid gap-4 [&_dd]:text-body-touch [&_dd]:text-text-secondary [&_dt]:font-display [&_dt]:text-display-s"
          events={summary.events}
          titles={titles}
          locale={locale}
          labels={{
            attending: (count, list) =>
              t(count === 1 ? 'summary.attendingOne' : 'summary.attendingMany', { names: list }),
            declined: (count, list) =>
              t(count === 1 ? 'summary.declinedOne' : 'summary.declinedMany', { names: list }),
            pending: (list) => t('summary.pending', { names: list }),
          }}
        />
        <div className="mt-4 grid gap-1 text-body-touch text-text-secondary">
          {summary.transfer.length ? (
            <p>{t('summary.transfer', { names: nameList(summary.transfer, locale) })}</p>
          ) : null}
          {summary.lodging.length ? (
            <p>{t('summary.lodging', { names: nameList(summary.lodging, locale) })}</p>
          ) : null}
          {view.message ? (
            <p className="break-words">
              {t('summary.message')}: <q>{view.message}</q>
            </p>
          ) : null}
        </div>
      </>
    );
  };

  const stored = view.guests.filter((g) => g.hasDietary);
  const back = (
    <Link
      href={`/g/${publicId}`}
      className="inline-flex min-h-11 items-center justify-center rounded-m text-body-touch text-text-secondary underline decoration-line-strong underline-offset-4"
    >
      {t('back')}
    </Link>
  );

  if (done || closed) {
    const coming = view.guests.some((g) => g.responses.some((r) => r.status === 'attending'));
    return (
      <>
        {header}
        <div className="grid gap-6 px-5 pb-12">
          <div className="text-center">
            <h1 ref={thanks} tabIndex={-1} className="font-display text-display-l outline-none">
              {closed ? t('closed.title') : t('thanks.title')}
            </h1>
            <p className="mx-auto mt-2 max-w-sm text-body-touch text-text-secondary">
              {closed ? t('closed.body') : t(coming ? 'thanks.coming' : 'thanks.declined')}
            </p>
          </div>
          {alerts}
          {view.respondedAt ? (
            <div className="border-y border-line-strong py-5">{summaryOf()}</div>
          ) : null}
          {closed && stored.length ? (
            <div className="grid gap-3">
              {stored.map((guest) => (
                <div key={guest.id}>
                  <p className="text-body-touch font-medium">{guest.firstName}</p>
                  <StoredNote
                    name={guest.firstName}
                    busy={withdrawing === guest.id}
                    onWithdraw={() => withdraw(guest.id)}
                  />
                </div>
              ))}
            </div>
          ) : null}
          <div className="grid gap-2">
            {closed ? null : (
              <>
                {view.deadline ? (
                  <p className="text-center text-small text-text-muted">
                    {t('changeUntil', { date: dayMonth(view.deadline, locale) })}
                  </p>
                ) : null}
                <Button
                  variant="secondary"
                  size="guest"
                  block
                  onClick={() => {
                    setDone(false);
                    setProblem(null);
                  }}
                >
                  {t('thanks.edit')}
                </Button>
              </>
            )}
            {back}
          </div>
          <PersonalLink publicId={publicId} labels={personalLinkLabels} />
        </div>
      </>
    );
  }

  const pending = form.people.filter((p) => eventIds.some((id) => !p.answers[id]?.status));
  const children = form.people.filter((p) => p.ageGroup !== 'adult' || p.id === null);
  const first = view.events[0];
  const household = nameList(
    view.guests.map((g) => shortNames(view.guests).get(g.id)!),
    locale,
  );

  return (
    // While typing, the button leaves the bottom edge so the keyboard never covers the field.
    <form onSubmit={submit} noValidate className="group/form">
      {header}
      <div className="px-5 pb-6 text-center">
        <h1 className="font-display text-display-l">{t('title')}</h1>
        <p className="mx-auto mt-1 max-w-sm text-body-touch text-text-muted">
          {view.deadline
            ? t('hintUntil', { names: household, date: dayMonth(view.deadline, locale) })
            : t('hintOpen', { names: household })}
        </p>
      </div>
      <div className="grid gap-3">
        {view.events.map((event) => (
          <EventBlock
            key={event.id}
            event={event}
            title={titles.get(event.id) ?? ''}
            people={form.people}
            personName={personName}
            locale={locale}
            fallback={fallback}
            copyLabel={
              first && event.id !== first.id
                ? first.kind === 'ceremony' && !first.title
                  ? t('sameAsCeremony')
                  : t('sameAs', { event: titles.get(first.id) ?? '' })
                : null
            }
            onAnswer={(key, value) => answer(event.id, key, value)}
            onAllAttend={() =>
              form.people.forEach((p) => answer(event.id, p.key, { status: 'attending' }))
            }
            onCopy={() =>
              form.people.forEach((p) => {
                const source = first && p.answers[first.id];
                if (source?.status) answer(event.id, p.key, { status: source.status });
              })
            }
          />
        ))}

        {canAdd || companions.length || view.guests.some((g) => g.isPlusOne) ? (
          <section className="grid gap-3 border-y border-line bg-surface px-5 py-5">
            {form.people
              .filter((p) => p.isPlusOne)
              .map((person) => (
                <fieldset key={person.key} className="grid min-w-0 gap-2">
                  <legend className="mb-1 text-body-touch font-medium">
                    {t('companion.title')}
                  </legend>
                  <div className="grid grid-cols-2 gap-2">
                    {(['firstName', 'lastName'] as const).map((field) => (
                      <label key={field} className="grid min-w-0 gap-1.5">
                        <span className="text-small text-text-secondary">
                          {t(`companion.${field}`)}
                        </span>
                        <input
                          type="text"
                          maxLength={80}
                          required={field === 'firstName'}
                          autoComplete="off"
                          autoCapitalize="words"
                          aria-invalid={
                            (field === 'firstName' && nameError && !person.firstName.trim()) ||
                            undefined
                          }
                          value={person[field]}
                          onChange={(event) =>
                            patch(person.key, () => ({ [field]: event.target.value }))
                          }
                          className={cx(controlClass, controlHeight, '!text-input')}
                        />
                      </label>
                    ))}
                  </div>
                  {person.id === null ? (
                    <button
                      type="button"
                      onClick={() =>
                        setForm((current) => ({
                          ...current,
                          people: current.people.filter((p) => p.key !== person.key),
                        }))
                      }
                      className="inline-flex min-h-11 items-center gap-2 justify-self-start rounded-m text-body text-text-secondary"
                    >
                      <X size={16} aria-hidden="true" />
                      {t('companion.remove')}
                    </button>
                  ) : null}
                </fieldset>
              ))}
            {canAdd ? (
              <Button
                variant="secondary"
                size="lg"
                icon={UserPlus}
                onClick={() =>
                  setForm((current) => ({
                    ...current,
                    people: [...current.people, newCompanion(newKey(), eventIds)],
                  }))
                }
              >
                {t('companion.add')}
              </Button>
            ) : null}
          </section>
        ) : null}

        <section
          aria-labelledby="extras-title"
          className="grid grid-cols-1 gap-4 border-y border-line bg-surface px-5 py-5"
        >
          <h2 id="extras-title" className="font-display text-display-m">
            {t('extras.title')}
          </h2>
          {children.length ? (
            <div className="grid gap-2">
              {children.map((person) => (
                <div key={person.key} className="flex items-center gap-3">
                  <span aria-hidden="true" className="min-w-0 flex-1 text-body-touch break-words">
                    {t('ageFor', { name: personName(person) })}
                  </span>
                  <span className="flex w-40 shrink-0">
                    <NativeSelect
                      label={t('ageFor', { name: personName(person) })}
                      value={person.ageGroup}
                      onChange={(value) =>
                        patch(person.key, () => ({ ageGroup: value as Person['ageGroup'] }))
                      }
                    >
                      {AGES.map((age) => (
                        <option key={age} value={age}>
                          {t(`ages.${age}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {(['transfer', 'lodging'] as const).map((field) => (
            <Need
              key={field}
              field={field}
              label={t(`extras.${field}`)}
              people={form.people}
              personName={personName}
              onChange={(keys, value) =>
                keys.forEach((key) => patch(key, () => ({ [field]: value })))
              }
            />
          ))}
          <DietarySection
            people={form.people}
            personName={personName}
            consent={form.consent}
            busy={withdrawing}
            onText={(key, dietary) => patch(key, () => ({ dietary }))}
            onConsent={(consent) => setForm((current) => ({ ...current, consent }))}
            onWithdraw={withdraw}
          />
          <label className="grid gap-1.5">
            <span className="text-small text-text-secondary">{t('message')}</span>
            <textarea
              rows={3}
              maxLength={1000}
              value={form.message}
              onChange={(event) =>
                setForm((current) => ({ ...current, message: event.target.value }))
              }
              className={cx(controlClass, '!text-input resize-y py-2.5')}
            />
          </label>
        </section>
      </div>

      <div className="px-5 pt-4 text-center">
        {pending.length && hasAnyAnswer(form) ? (
          <p className="text-small text-text-muted">
            {t('unanswered', { names: nameList(pending.map(personName), locale) })}
          </p>
        ) : null}
        {back}
      </div>

      <div className="sticky bottom-0 z-10 grid gap-2 border-t border-line-strong bg-bg px-5 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] group-has-[input[type=text]:focus,textarea:focus]/form:static">
        {alerts}
        <Button type="submit" variant="primary" size="guest" block loading={busy}>
          {busy ? t('sending') : view.respondedAt ? t('submitChange') : t('submit')}
        </Button>
      </div>
    </form>
  );
}
