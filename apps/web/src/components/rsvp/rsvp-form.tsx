'use client';

import type { Locale } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { UserPlus, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api/client';
import { guestConsent, isAccepted } from '@/lib/dietary-consent';
import { readDraft, useDraft } from '@/lib/query/draft';
import { PersonalLink, type PersonalLinkLabels } from '../invitation/personal-link';
import { SummaryList } from '../invitation/summary-list';
import { dayMonth, nameList, shortNames } from '../invitation/text';
import { Button } from '../ui/button';
import { cx } from '../ui/cx';
import { controlClass, controlHeight } from '../ui/field';
import { Notice } from '../ui/inline-error';
import { UntilReady } from '../ui/until-ready';
import { useHydrated } from '../ui/use-media-query';
import { DietarySection, StoredNote } from './dietary-section';
import { EventBlock, NativeSelect } from './event-block';
import { Need } from './extras';
import {
  asSummaryPeople,
  formFromView,
  hasAnyAnswer,
  mergeForms,
  newCompanion,
  toRequest,
  withoutPrivate,
  type Answer,
  type Form,
  type Person,
} from './form-state';
import paper from './paper.module.css';
import { RemoveCompanion } from './remove-companion';
import { useSendBarReturn } from './use-send-bar-return';
import { summarize } from './summary';

const AGES = ['adult', 'teen', 'child', 'infant'] as const;
const TIMEOUT_MS = 20_000;

/** randomUUID needs a secure context; a phone on a local address has none. */
const newKey = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

interface Saved {
  base: Form;
  form: Form;
}

type Problem =
  | { kind: 'error'; text: string }
  | { kind: 'conflict'; names: string[] }
  | { kind: 'withdrawn' | 'removed' | 'otherFamily' | 'restored' };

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
  // The deadline passed with answers on the page: they stay readable, to be passed on by hand.
  const [unsent, setUnsent] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const thanks = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const hydrated = useHydrated();
  const formElement = useSendBarReturn();

  const publicId = view.publicId;
  const titles = new Map(titleList);
  const eventIds = view.events.map((e) => e.id);
  const fallback = view.wedding.defaultLocale;
  const names = shortNames(form.people.map((p) => ({ ...p, id: p.key })));
  const personName = (person: Person) => names.get(person.key) || t('companion.title');
  const companions = form.people.filter((p) => p.id === null);
  const canAdd = view.plusOnes.remaining > companions.length;
  const closed = view.answers !== 'open';
  const consentText = guestConsent(view.studioConnected, locale);

  useEffect(() => {
    if (done) thanks.current?.focus();
  }, [done]);

  const draftKey = `rsvp:${view.householdPublicId}`;
  // Answers typed before the page was reloaded, folded into what the server holds now.
  useEffect(() => {
    const saved = readDraft<Saved>(`rsvp:${initial.householdPublicId}`, 'device');
    if (!saved || initial.answers !== 'open') return;
    const theirs = formFromView(initial);
    queueMicrotask(() => {
      const { form } = mergeForms(saved.base, saved.form, theirs, initial.plusOnes.remaining);
      // What the copy held may have been sent or taken back since: then nothing was restored.
      if (JSON.stringify(withoutPrivate(form)) === JSON.stringify(withoutPrivate(theirs))) return;
      setForm(form);
      setProblem({ kind: 'restored' });
    });
  }, [initial]);
  const copy = useMemo(
    () => ({ base: withoutPrivate(base), form: withoutPrivate(form) }),
    [base, form],
  );
  const changed = JSON.stringify(copy.base) !== JSON.stringify(copy.form);
  const forget = useDraft(draftKey, copy, changed, 'device');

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
    // Another family's link was opened here since: reloading on our own would swap the names
    // under the person's hands, so it is explained and left to them.
    if (code === 'household_mismatch') {
      setProblem({ kind: 'otherFamily' });
      return;
    }
    // The cookie now stands for something else: only a freshly rendered page can say what.
    if (['link_revoked', 'unauthenticated', 'csrf_failed'].includes(code)) {
      location.reload();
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
    if (code === 'deadline_passed') {
      setView({ ...view, answers: 'contact_couple' });
      setUnsent(changed);
      // The block of unsent answers says it all; an error box above it would only repeat.
      if (changed) return;
    }
    if (code === 'plus_one_limit') await reload().catch(() => undefined);
    // The refresh it asks for does not bring a typed dietary note back, so nothing is promised.
    const kept = code === 'consent_text_changed' ? '' : ` ${t('kept')}`;
    setProblem({ kind: 'error', text: `${errors(code)}${kept}` });
  };

  // Focus moves once the notice is on the page: it is hidden while empty, and the button that
  // had focus may be gone with what it did.
  const focusAlert = useRef(false);
  const showProblem = () => {
    focusAlert.current = true;
  };
  useEffect(() => {
    if (!focusAlert.current || !problem) return;
    focusAlert.current = false;
    alert.current?.focus();
  }, [problem]);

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
      forget();
      setView(next);
      setBase(saved);
      // Text that was not sent for lack of consent is not kept around either.
      setForm(saved);
      setDone(true);
      scrollTo(0, 0);
    } catch (error) {
      await fail(error);
      showProblem();
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  };

  /** Takes back something already saved: a dietary note, or a companion. */
  const takeBack = async (
    path: string,
    guestId: string,
    kind: 'withdrawn' | 'removed',
    mark: (guestId: string | null) => void,
  ) => {
    mark(guestId);
    setProblem(null);
    try {
      const next = await api<GuestViewDto>(`/guest/${publicId}/${path}`, {
        method: 'POST',
        body: {
          householdPublicId: view.householdPublicId,
          householdVersion: view.householdVersion,
          guestId,
        },
        guest: publicId,
      });
      adopt(next);
      setProblem({ kind });
      showProblem();
    } catch (error) {
      await fail(error);
      showProblem();
    } finally {
      mark(null);
    }
  };
  const withdraw = (guestId: string) =>
    takeBack('dietary/withdraw', guestId, 'withdrawn', setWithdrawing);
  const removeCompanion = (guestId: string) =>
    takeBack('plus-ones/remove', guestId, 'removed', setRemoving);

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
      {problem?.kind === 'removed' ? <Notice tone="ok">{t('companion.removed')}</Notice> : null}
      {problem?.kind === 'restored' ? <Notice>{t('restored')}</Notice> : null}
      {problem?.kind === 'otherFamily' ? (
        <Notice tone="warn">
          <strong className="block font-medium">{t('otherFamily.title')}</strong>
          {t('otherFamily.body')}
          <Button className="mt-2 flex" onClick={() => location.reload()}>
            {t('otherFamily.reload')}
          </Button>
        </Notice>
      ) : null}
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

  const summaryOf = (people: Parameters<typeof summarize>[1], message: string | null) => {
    const summary = summarize(eventIds, people);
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
          {message ? (
            <p>
              {t('summary.message')}: <q>{message}</q>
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
        {/* Names and messages may be one long word: they break rather than widen the page. */}
        <div className="grid grid-cols-1 gap-6 px-5 pb-12 wrap-anywhere">
          <div className="text-center">
            <h1 ref={thanks} tabIndex={-1} className="font-display text-display-l outline-none">
              {closed ? t('closed.title') : t('thanks.title')}
            </h1>
            <p className="mx-auto mt-2 max-w-sm text-body-touch text-text-secondary">
              {closed ? t('closed.body') : t(coming ? 'thanks.coming' : 'thanks.declined')}
            </p>
          </div>
          {alerts}
          {unsent ? (
            <section aria-labelledby="unsent-title" className="border-y border-warn py-5">
              <h2 id="unsent-title" className="font-display text-display-m">
                {t('unsent.title')}
              </h2>
              <p className="mt-1 mb-4 text-body-touch text-text-secondary">{t('unsent.body')}</p>
              {summaryOf(asSummaryPeople(form), form.message.trim() || null)}
            </section>
          ) : null}
          {view.respondedAt ? (
            <div className="border-y border-line-strong py-5">
              {unsent ? (
                <p className="mb-3 text-small text-text-muted">{t('unsent.saved')}</p>
              ) : null}
              {summaryOf(view.guests, view.message)}
            </div>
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
  // A companion's age is asked next to their name.
  const children = form.people.filter((p) => !p.isPlusOne && p.ageGroup !== 'adult');
  const first = view.events[0];
  const household = nameList(
    view.guests.map((g) => shortNames(view.guests).get(g.id)!),
    locale,
  );

  return (
    // `data-keys` is for the send bar, see paper.module.css.
    <form
      ref={formElement}
      onSubmit={submit}
      method="post"
      noValidate
      // A browser that restored old values here would show what the form does not hold.
      autoComplete="off"
      onKeyUp={(e) => (e.currentTarget.dataset.keys = '1')}
      onClick={(e) => e.detail && (e.currentTarget.dataset.keys = '')}
    >
      {header}
      <UntilReady>
        <div className="px-5 pb-6 text-center">
          <h1 className="font-display text-display-l">{t('title')}</h1>
          <p className="mx-auto mt-1 max-w-sm text-body-touch text-text-muted wrap-anywhere">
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
                  <fieldset key={person.key} className="grid min-w-0 gap-2 wrap-anywhere">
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
                    {person.id === null || person.ageGroup !== 'adult' ? (
                      <label className="grid min-w-0 gap-1.5">
                        <span className="text-small text-text-secondary">{t('companion.age')}</span>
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
                      </label>
                    ) : null}
                    {person.id !== null ? (
                      <RemoveCompanion
                        name={personName(person)}
                        busy={removing === person.id}
                        onRemove={() => removeCompanion(person.id!)}
                      />
                    ) : (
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
                    )}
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
                    <span
                      aria-hidden="true"
                      className="min-w-0 flex-1 text-body-touch wrap-anywhere"
                    >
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
              note={consentText.note}
              consent={isAccepted(form.consent, consentText.shown)}
              busy={withdrawing}
              onText={(key, dietary) => patch(key, () => ({ dietary }))}
              onConsent={(ticked) =>
                setForm((current) => ({ ...current, consent: ticked ? consentText.shown : null }))
              }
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

        <div
          data-send-bar
          className="sticky bottom-0 z-10 grid gap-2 border-t border-line-strong bg-bg px-5 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))]"
        >
          {alerts}
          <div>
            <Button type="submit" variant="primary" size="guest" block loading={busy}>
              {hydrated ? (
                busy ? (
                  t('sending')
                ) : view.respondedAt ? (
                  t('submitChange')
                ) : (
                  t('submit')
                )
              ) : (
                // The stylesheet decides which of these is read: see `.waiting`.
                <span className={paper.waiting}>
                  <span>{view.respondedAt ? t('submitChange') : t('submit')}</span>
                  <span>{t('preparing')}</span>
                  <span>{t('needsScript')}</span>
                </span>
              )}
            </Button>
            {hydrated ? null : (
              // Shown by the stylesheet alone, and late: it must work when the script never comes.
              <div className={paper.stuck}>
                <p className="pt-2 text-center text-small text-text-secondary">
                  {t('stuck')}{' '}
                  <a
                    href={`/g/${publicId}/rsvp`}
                    className="inline-flex min-h-11 items-center underline underline-offset-4"
                  >
                    {t('stuckReload')}
                  </a>
                </p>
              </div>
            )}
          </div>
        </div>
      </UntilReady>
    </form>
  );
}
