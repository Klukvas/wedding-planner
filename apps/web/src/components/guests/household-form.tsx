'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type {
  AddedGuestDto,
  CreateHouseholdInput,
  GuestRemovalImpact,
  HouseholdDto,
} from '@wp/core/contracts/guests';
import { Plus, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { Disclosure } from '@/components/wedding/disclosure';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input, PhoneInput, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Stepper } from '@/components/ui/stepper';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { coupleDietaryBody } from '@/lib/dietary-consent';
import { LOCALE_NAMES } from '@/lib/locales';
import { readDraft, useDraft } from '@/lib/query/draft';
import { useErrorText } from '@/lib/query/use-error-text';
import {
  blankGuest,
  changedFields,
  guestBody,
  householdBody,
  householdDraft,
  rebase,
  remoteChanges,
  same,
  saveDraftFields,
  type SavedDraft,
  type GuestDraft,
  type HouseholdDraft,
  type RemoteChange,
} from './draft';
import {
  AGE_GROUP_ORDER,
  guestName,
  languageChoices,
  SIDE_ORDER,
  type AgeGroup,
  type Side,
} from './model';
import { useReadGuests, useRefreshGuests, useStoreHousehold, weddingPath } from './queries';
import { confirmedSelection, confirmRemoval, deleteOnce, removedPeople } from './removal';
import { RemovalImpact } from './removal-impact';
import { RemoteNotice } from './remote-notice';
import { useEventLabel } from './toolbar';

export interface HouseholdFormProps {
  weddingId: string;
  /** Absent: a new household. */
  household?: HouseholdDto;
  events: readonly EventDto[];
  partners: readonly [string, string];
  /** Languages the wedding has enabled. */
  locales: readonly Locale[];
  groups: readonly string[];
  /** Stored dietary notes by guest id; null without the permission to see them. */
  dietary: ReadonlyMap<string, string> | null;
  canWriteDietary: boolean;
  canDelete: boolean;
  formId: string;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onDone: (household: HouseholdDto) => void;
}

type Confirmation =
  | { kind: 'events'; seats: number }
  | { kind: 'people'; ids: string[]; names: string[]; impact: GuestRemovalImpact };

const withDietary = (
  draft: HouseholdDraft,
  initial: HouseholdDraft,
  dietary: ReadonlyMap<string, string> | null,
): HouseholdDraft => ({
  ...draft,
  guests: draft.guests.map((g) => ({
    ...g,
    dietary:
      (g.id && dietary?.get(g.id)) || initial.guests.find((x) => x.key === g.key)?.dietary || '',
  })),
});

export function HouseholdForm(props: HouseholdFormProps) {
  const { weddingId, household, events, partners, groups, dietary, formId } = props;
  const t = useTranslations('guests');
  const common = useTranslations('common');
  // The attestation is read in the language of this screen.
  const screenLocale = useLocale() as Locale;
  const label = useEventLabel();
  const errorText = useErrorText();
  const toast = useToast();
  const store = useStoreHousehold(weddingId);
  const client = useQueryClient();
  const refresh = useRefreshGuests(weddingId);
  const readList = useReadGuests(weddingId);
  const groupList = useId();

  const draftKey = `household:${weddingId}:${household?.id ?? 'new'}`;
  const [restored] = useState(() => readDraft<SavedDraft>(draftKey));
  // What the fields are compared with: the household as the form last read it.
  const [initial, setInitial] = useState<HouseholdDraft>(
    () =>
      restored?.initial ??
      (household
        ? householdDraft(household, dietary)
        : {
            name: '',
            phone: '',
            email: '',
            locale: 'auto',
            note: '',
            plusOnes: 0,
            eventIds: events.map((e) => e.id),
            guests: [blankGuest('new-0')],
          }),
  );
  const [draft, setDraft] = useState(() =>
    restored ? withDietary(restored.draft, initial, dietary) : initial,
  );
  const [tried, setTried] = useState(false);
  const [question, setQuestion] = useState<Confirmation | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const [discarded, setDiscarded] = useState(false);
  const [remote, setRemote] = useState<RemoteChange[] | null>(null);
  // The household as the server last returned it; a save that stops halfway continues from here.
  const stored = useRef(restored?.stored ?? household);
  // The same, for the draft kept in the tab: a render may not read the ref.
  const [seen, setSeen] = useState(restored?.stored ?? household);
  const keep = (next: HouseholdDto) => {
    stored.current = next;
    setSeen(next);
  };
  const savedDietary = useRef(new Map(dietary ?? []));
  const [submitted, setSubmitted] = useState(restored?.submitted ?? initial);
  const sent = useRef(submitted);
  const record = (next: HouseholdDraft) => {
    sent.current = next;
    setSubmitted(next);
  };
  const notice = useRef<HTMLDivElement>(null);
  const addPerson = useRef<HTMLButtonElement>(null);
  const dirty = !same(draft, initial) || !same(draft, submitted);
  const copy = useMemo(
    () => saveDraftFields(initial, draft, submitted, seen),
    [initial, draft, submitted, seen],
  );
  const forget = useDraft(draftKey, copy, dirty);

  const { onDirty } = props;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const change = (next: HouseholdDraft) => setDraft(next);
  const set = <K extends keyof HouseholdDraft>(key: K, value: HouseholdDraft[K]) =>
    change({ ...draft, [key]: value });
  const setGuest = (key: string, patch: Partial<GuestDraft>) =>
    set(
      'guests',
      draft.guests.map((g) => (g.key === key ? { ...g, ...patch } : g)),
    );

  /** New or edited diet text needs the person's consent before it is kept. */
  const newDietary = (g: GuestDraft) => {
    const before = initial.guests.find((x) => x.key === g.key)?.dietary ?? '';
    return g.dietary.trim() !== '' && g.dietary.trim() !== before.trim();
  };
  const needsConsent = (g: GuestDraft) => newDietary(g) && !g.consent;

  const saveDietary = async (guests: GuestDraft[]) => {
    if (!dietary || !props.canWriteDietary) return;
    for (const g of guests) {
      const text = g.dietary.trim();
      const before = savedDietary.current.get(g.id ?? '') ?? '';
      if (!g.id || text === before) continue;
      const path = `${weddingPath(weddingId)}/guests/${g.id}/dietary`;
      const body = coupleDietaryBody(text, g.consent, screenLocale);
      if (text) await api(path, { method: 'PUT', body });
      else await api(path, { method: 'DELETE' });
      savedDietary.current.set(g.id, text);
    }
  };

  const create = async (): Promise<HouseholdDto> => {
    const body: CreateHouseholdInput = {
      ...householdBody(draft),
      guests: draft.guests.map(guestBody),
    };
    const created = await api<HouseholdDto>(`${weddingPath(weddingId)}/households`, {
      method: 'POST',
      body,
    });
    keep(created);
    const guests = draft.guests.map((g, index) => ({ ...g, id: created.guests[index]?.id }));
    // From here the household exists: a failed dietary note must not create it twice.
    const next = { ...householdDraft(created, null), guests };
    record(next);
    setInitial(next);
    setDraft(next);
    await saveDietary(guests);
    return api<HouseholdDto>(`${weddingPath(weddingId)}/households/${created.id}`);
  };

  /** Sends only what was changed here, chaining the version each answer brings. */
  const update = async (approval: Confirmation | null): Promise<HouseholdDto> => {
    const path = `${weddingPath(weddingId)}/households/${stored.current!.id}`;
    const patch = changedFields(householdBody(sent.current), householdBody(draft));
    if (Object.keys(patch).length > 0) {
      keep(
        await api<HouseholdDto>(path, {
          method: 'PATCH',
          body: {
            ...patch,
            version: stored.current!.version,
            confirm: approval?.kind === 'events',
          },
        }),
      );
      const { guests } = sent.current;
      record({ ...draft, guests });
    }
    let people = draft.guests;
    const settle = (guest: GuestDraft) => {
      record({
        ...sent.current,
        guests: [...sent.current.guests.filter((g) => g.id !== guest.id), guest],
      });
    };
    for (const g of people) {
      const before = sent.current.guests.find((x) => x.id === g.id);
      if (!g.id) {
        const { createdGuestId, ...next } = await api<AddedGuestDto>(`${path}/guests`, {
          method: 'POST',
          body: guestBody(g),
        });
        keep(next);
        const saved = { ...g, id: createdGuestId };
        people = people.map((x) => (x.key === g.key ? saved : x));
        setDraft((current) => ({
          ...current,
          guests: current.guests.map((x) => (x.key === g.key ? { ...x, id: createdGuestId } : x)),
        }));
        settle(saved);
      } else if (before) {
        const fields = changedFields(guestBody(before), guestBody(g));
        if (Object.keys(fields).length === 0) continue;
        keep(
          await api<HouseholdDto>(`${weddingPath(weddingId)}/guests/${g.id}`, {
            method: 'PATCH',
            body: { ...fields, householdVersion: stored.current!.version },
          }),
        );
        settle(g);
      }
    }
    // Only people this form showed and then removed: a companion who joined meanwhile stays.
    const gone = removedPeople(sent.current.guests, people);
    if (gone.length) {
      const guestIds = gone.map((g) => g.id);
      const confirmation =
        approval?.kind === 'people' && confirmedSelection(guestIds, approval.ids)
          ? confirmRemoval(approval.impact)
          : { confirm: false };
      try {
        await deleteOnce(
          { client, weddingId },
          guestIds,
          () =>
            api(`${weddingPath(weddingId)}/guests/bulk`, {
              method: 'POST',
              body: { action: 'delete', guestIds, ...confirmation },
            }),
          readList,
          stored.current!.id,
        );
      } catch (error) {
        if (error instanceof ApiError && error.code === 'confirmation_required') {
          setQuestion({
            kind: 'people',
            ids: guestIds,
            names: gone.map(guestName),
            impact: error.details as GuestRemovalImpact,
          });
        }
        throw error;
      }
      const removed = new Set(guestIds);
      record({
        ...sent.current,
        guests: sent.current.guests.filter((g) => !g.id || !removed.has(g.id)),
      });
      await refresh();
    }
    await saveDietary(people);
    return api<HouseholdDto>(path);
  };

  const catchUp = async (error: ApiError) => {
    const before = stored.current!;
    const theirs =
      (error.details as { household?: HouseholdDto } | undefined)?.household ??
      (await api<HouseholdDto>(`${weddingPath(weddingId)}/households/${before.id}`));
    setQuestion(null);
    const next = householdDraft(theirs, savedDietary.current);
    setRemote(remoteChanges(before, theirs));
    // Read now: the updater runs after the reference has moved on to the new household.
    const from = sent.current;
    setDraft((mine) => rebase(from, mine, next));
    keep(theirs);
    record(next);
    setInitial(next);
    requestAnimationFrame(() => notice.current?.focus());
  };

  const save = useMutation({
    meta: { silent: true },
    mutationFn: (approval: Confirmation | null) => (stored.current ? update(approval) : create()),
    onMutate: () => {
      setProblem(null);
      setRemote(null);
      props.onBusy(true);
    },
    onSettled: () => props.onBusy(false),
    onSuccess: (next) => {
      store(next);
      forget();
      props.onDirty(false);
      toast({ message: household ? common('saved') : t('form.added', { name: next.name }) });
      props.onDone(next);
    },
    onError: async (error) => {
      void refresh();
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        const impact = error.details as GuestRemovalImpact | { seats: number };
        if (!('dietaryNotes' in impact)) setQuestion({ kind: 'events', seats: impact.seats });
        return;
      }
      if (error instanceof ApiError && error.code === 'stale_version' && stored.current) {
        await catchUp(error).catch(setProblem);
        return;
      }
      setProblem(error);
      // The field the server refused may be far below the button that was pressed.
      if (error instanceof ApiError && error.code === 'validation_failed') focusInvalid();
    },
  });

  const focusInvalid = () =>
    requestAnimationFrame(() =>
      document.getElementById(formId)?.querySelector<HTMLElement>('[aria-invalid]')?.focus(),
    );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    const invalid = draft.guests.some((g) => !g.firstName.trim() || needsConsent(g));
    if (invalid) {
      focusInvalid();
      return;
    }
    if (!save.isPending) save.mutate(null);
  };

  const discard = () => {
    forget();
    const fresh = household ? householdDraft(household, dietary) : null;
    if (household) keep(household);
    if (fresh) {
      record(fresh);
      setInitial(fresh);
      setDraft(fresh);
    } else {
      setDraft(initial);
    }
    setDiscarded(true);
  };

  const fieldProblem = (path: string) =>
    problem instanceof ApiError &&
    problem.code === 'validation_failed' &&
    (problem.details as { path: string }[] | undefined)?.some((d) => d.path === path);

  return (
    <form id={formId} onSubmit={submit} method="post" noValidate className="grid gap-5">
      {restored && !discarded && dirty ? (
        <Notice
          role="status"
          action={
            <Button size="xs" variant="quiet" onClick={discard}>
              {t('form.discardDraft')}
            </Button>
          }
        >
          {t('form.restoredDraft')}
        </Notice>
      ) : null}
      {remote ? <RemoteNotice changes={remote} events={events} ref={notice} /> : null}
      {problem ? <InlineError>{errorText(problem)}</InlineError> : null}

      <datalist id={groupList}>
        {groups.map((group) => (
          <option key={group} value={group} />
        ))}
      </datalist>

      {draft.guests.map((guest, index) => (
        <fieldset key={guest.key} className="grid min-w-0 gap-3 border-b border-line pb-4">
          <legend className="sr-only">{t('form.person', { n: index + 1 })}</legend>
          <div className="flex items-end gap-2">
            <div className="grid min-w-0 flex-1 gap-3 min-[420px]:grid-cols-2">
              <Field
                label={t('form.firstName')}
                error={tried && !guest.firstName.trim() ? t('form.firstNameMissing') : null}
              >
                <Input
                  value={guest.firstName}
                  onChange={(e) => setGuest(guest.key, { firstName: e.target.value })}
                  maxLength={80}
                  autoComplete="off"
                  autoCapitalize="words"
                  data-autofocus={!household && index === 0 ? true : undefined}
                />
              </Field>
              <Field label={t('form.lastName')}>
                <Input
                  value={guest.lastName}
                  onChange={(e) => setGuest(guest.key, { lastName: e.target.value })}
                  maxLength={80}
                  autoComplete="off"
                  autoCapitalize="words"
                />
              </Field>
            </div>
            {draft.guests.length > 1 && (!guest.id || props.canDelete) ? (
              <IconButton
                icon={Trash2}
                label={t('form.removePerson', {
                  name: guestName(guest) || t('form.person', { n: index + 1 }),
                })}
                onClick={() => {
                  set(
                    'guests',
                    draft.guests.filter((g) => g.key !== guest.key),
                  );
                  addPerson.current?.focus();
                }}
                className="mb-0.5 md:mb-0.5"
              />
            ) : null}
          </div>
          <Field label={t('form.age')}>
            <Select
              value={guest.ageGroup}
              onValueChange={(value) => setGuest(guest.key, { ageGroup: value as AgeGroup })}
              options={AGE_GROUP_ORDER.map((age) => ({ value: age, label: t(`age.${age}`) }))}
            />
          </Field>
          <Disclosure summary={t('form.more')}>
            <div className="grid gap-3 min-[420px]:grid-cols-2">
              <Field label={t('filters.side')}>
                <Select
                  value={guest.side}
                  onValueChange={(value) => setGuest(guest.key, { side: value as Side | 'none' })}
                  options={[
                    { value: 'none', label: t('side.none') },
                    ...SIDE_ORDER.map((side) => ({
                      value: side,
                      label:
                        side === 'both'
                          ? t('side.both')
                          : t('side.of', { name: partners[side === 'partner1' ? 0 : 1] }),
                    })),
                  ]}
                />
              </Field>
              <Field label={t('filters.group')}>
                <Input
                  value={guest.groupName}
                  onChange={(e) => setGuest(guest.key, { groupName: e.target.value })}
                  list={groupList}
                  maxLength={80}
                />
              </Field>
            </div>
            <Field label={t('form.tags')} hint={t('form.tagsHint')}>
              <Input
                value={guest.tags}
                onChange={(e) => setGuest(guest.key, { tags: e.target.value })}
              />
            </Field>
            <div>
              <Checkbox
                label={t('form.transfer')}
                checked={guest.needsTransfer}
                onChange={(e) => setGuest(guest.key, { needsTransfer: e.target.checked })}
              />
              <Checkbox
                label={t('form.lodging')}
                checked={guest.needsLodging}
                onChange={(e) => setGuest(guest.key, { needsLodging: e.target.checked })}
              />
            </div>
            <Field label={t('form.logisticsNote')} hint={t('form.private')}>
              <Input
                value={guest.logisticsNote}
                onChange={(e) => setGuest(guest.key, { logisticsNote: e.target.value })}
                maxLength={500}
              />
            </Field>
            {dietary && props.canWriteDietary ? (
              <Field label={t('form.dietary')} hint={t('form.dietaryHint')}>
                <Textarea
                  rows={2}
                  value={guest.dietary}
                  onChange={(e) => setGuest(guest.key, { dietary: e.target.value, consent: false })}
                  maxLength={500}
                />
              </Field>
            ) : null}
          </Disclosure>
          {guest.dietary.trim() !== '' && newDietary(guest) ? (
            <div>
              <Checkbox
                label={t('form.attest')}
                checked={guest.consent}
                invalid={tried && needsConsent(guest)}
                onChange={(e) => setGuest(guest.key, { consent: e.target.checked })}
              />
              {tried && needsConsent(guest) ? (
                <p role="alert" className="text-caption text-danger">
                  {t('form.attestMissing')}
                </p>
              ) : null}
            </div>
          ) : null}
        </fieldset>
      ))}
      <Button
        ref={addPerson}
        className="-mt-2 justify-self-start"
        size="sm"
        icon={Plus}
        onClick={() => {
          const key = crypto.randomUUID();
          // Focus within the click itself: a later focus would pull away a person who has
          // already moved on to another field, and the rest of their typing with them.
          flushSync(() => set('guests', [...draft.guests, blankGuest(key, draft.guests.at(-1))]));
          const inputs = document
            .getElementById(formId)
            ?.querySelectorAll<HTMLInputElement>('fieldset input[autocapitalize="words"]');
          inputs?.[inputs.length - 2]?.focus();
        }}
      >
        {t('form.addPerson')}
      </Button>

      {events.length > 0 ? (
        <fieldset className="min-w-0">
          <legend className="mb-1 font-medium">{t('form.invitedTo')}</legend>
          {events.map((event) => (
            <Checkbox
              key={event.id}
              label={label(event)}
              checked={draft.eventIds.includes(event.id)}
              onChange={(e) =>
                set(
                  'eventIds',
                  events
                    .map((x) => x.id)
                    .filter((id) =>
                      id === event.id ? e.target.checked : draft.eventIds.includes(id),
                    ),
                )
              }
            />
          ))}
        </fieldset>
      ) : null}

      <div className="flex items-center justify-between gap-4">
        <span className="min-w-0">
          <span className="block">{t('form.plusOnes')}</span>
          <span className="block text-caption text-text-muted">{t('form.plusOnesHint')}</span>
        </span>
        <Stepper
          label={t('form.plusOnes')}
          value={draft.plusOnes}
          max={10}
          onValueChange={(value) => set('plusOnes', value)}
        />
      </div>

      <div className="grid gap-3 border-t border-line pt-4">
        <Field
          label={t('form.phone')}
          error={fieldProblem('phone') ? t('form.phoneInvalid') : null}
        >
          <PhoneInput value={draft.phone} onChange={(e) => set('phone', e.target.value)} />
        </Field>
        <Field
          label={t('form.email')}
          error={fieldProblem('email') ? t('form.emailInvalid') : null}
        >
          <Input
            type="email"
            value={draft.email}
            onChange={(e) => set('email', e.target.value)}
            autoComplete="off"
            maxLength={254}
          />
        </Field>
        <Field label={t('form.language')} hint={t('form.languageHint')}>
          <Select
            value={draft.locale}
            onValueChange={(value) => set('locale', value as Locale | 'auto')}
            options={[
              { value: 'auto', label: t('form.languageAuto') },
              ...languageChoices(props.locales, household?.preferredLocale ?? undefined).map(
                (value) => {
                  const language = LOCALE_NAMES[value].name;
                  return {
                    value,
                    label: props.locales.includes(value)
                      ? language
                      : t('form.languageOff', { language }),
                  };
                },
              ),
            ]}
          />
        </Field>
        <Field label={t('form.name')} hint={t('form.nameHint')}>
          <Input value={draft.name} onChange={(e) => set('name', e.target.value)} maxLength={80} />
        </Field>
        <Field label={t('form.note')} hint={t('form.private')}>
          <Textarea
            rows={2}
            value={draft.note}
            onChange={(e) => set('note', e.target.value)}
            maxLength={1000}
          />
        </Field>
      </div>

      <ConfirmDialog
        open={question !== null}
        onOpenChange={(open) =>
          !open && setQuestion((current) => (current === question ? null : current))
        }
        title={t(question?.kind === 'people' ? 'removal.title' : 'seatedTitle')}
        description={
          question?.kind === 'people' ? (
            <RemovalImpact impact={question.impact} names={question.names} />
          ) : (
            t('seatedBody', { seats: question?.seats ?? 0 })
          )
        }
        confirmLabel={t(question?.kind === 'people' ? 'removal.confirm' : 'form.saveAnyway')}
        onConfirm={() => save.mutateAsync(question).catch(() => undefined)}
      />
    </form>
  );
}
