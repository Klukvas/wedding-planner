'use client';

import { useMutation } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type {
  CreateGuestInput,
  CreateHouseholdInput,
  GuestDto,
  HouseholdDto,
  UpdateHouseholdInput,
} from '@wp/core/contracts/guests';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Disclosure } from '@/components/wedding/disclosure';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { InlineError } from '@/components/ui/inline-error';
import { Input, PhoneInput, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Stepper } from '@/components/ui/stepper';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { LOCALE_NAMES } from '@/lib/locales';
import { useErrorText } from '@/lib/query/use-error-text';
import { parseTags } from './bulk-bar';
import { AGE_GROUP_ORDER, guestName, SIDE_ORDER, type AgeGroup, type Side } from './model';
import { useRefreshGuests, useStoreHousehold, weddingPath } from './queries';
import { useEventLabel } from './toolbar';

interface GuestDraft {
  key: string;
  id?: string;
  firstName: string;
  lastName: string;
  ageGroup: AgeGroup;
  side: Side | 'none';
  groupName: string;
  tags: string;
  needsTransfer: boolean;
  needsLodging: boolean;
  logisticsNote: string;
  dietary: string;
  consent: boolean;
}

interface Draft {
  name: string;
  phone: string;
  email: string;
  locale: Locale | 'auto';
  note: string;
  plusOnes: number;
  eventIds: string[];
  guests: GuestDraft[];
}

const blankGuest = (key: string, from?: GuestDraft): GuestDraft => ({
  key,
  firstName: '',
  // A family usually shares these; retyping them for every member is busywork.
  lastName: from?.lastName ?? '',
  ageGroup: 'adult',
  side: from?.side ?? 'none',
  groupName: from?.groupName ?? '',
  tags: '',
  needsTransfer: false,
  needsLodging: false,
  logisticsNote: '',
  dietary: '',
  consent: false,
});

const guestDraft = (guest: GuestDto, dietary: string): GuestDraft => ({
  key: guest.id,
  id: guest.id,
  firstName: guest.firstName,
  lastName: guest.lastName,
  ageGroup: guest.ageGroup,
  side: guest.side ?? 'none',
  groupName: guest.groupName ?? '',
  tags: guest.tags.join(', '),
  needsTransfer: guest.needsTransfer,
  needsLodging: guest.needsLodging,
  logisticsNote: guest.logisticsNote ?? '',
  dietary,
  consent: false,
});

const guestBody = (g: GuestDraft): CreateGuestInput => ({
  firstName: g.firstName.trim(),
  lastName: g.lastName.trim(),
  ageGroup: g.ageGroup,
  side: g.side === 'none' ? null : g.side,
  groupName: g.groupName.trim() || null,
  tags: parseTags(g.tags),
  needsTransfer: g.needsTransfer,
  needsLodging: g.needsLodging,
  logisticsNote: g.logisticsNote.trim() || null,
});

const householdBody = (d: Draft) => ({
  name: d.name.trim() || undefined,
  preferredLocale: d.locale === 'auto' ? null : d.locale,
  phone: d.phone.trim() || null,
  email: d.email.trim() || null,
  note: d.note.trim() || null,
  plusOnesAllowed: d.plusOnes,
  eventIds: [...d.eventIds].sort(),
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameGuest = (draft: GuestDraft, guest: GuestDto) =>
  same(guestBody(draft), guestBody(guestDraft(guest, '')));

export interface HouseholdFormProps {
  weddingId: string;
  /** Absent: a new household. */
  household?: HouseholdDto;
  events: readonly EventDto[];
  partners: readonly [string, string];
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

export function HouseholdForm(props: HouseholdFormProps) {
  const { weddingId, household, events, partners, groups, dietary, formId } = props;
  const t = useTranslations('guests');
  const common = useTranslations('common');
  const label = useEventLabel();
  const errorText = useErrorText();
  const toast = useToast();
  const store = useStoreHousehold(weddingId);
  const refresh = useRefreshGuests(weddingId);
  const groupList = useId();
  const nextKey = useRef(1);

  const [initial] = useState<Draft>(() => ({
    name: household?.name ?? '',
    phone: household?.phoneE164 ?? '',
    email: household?.email ?? '',
    locale: household?.preferredLocale ?? 'auto',
    note: household?.note ?? '',
    plusOnes: household?.plusOnesAllowed ?? 0,
    eventIds: household?.eventIds ?? events.map((e) => e.id),
    guests: household
      ? household.guests.map((g) => guestDraft(g, dietary?.get(g.id) ?? ''))
      : [blankGuest('new-0')],
  }));
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const [seats, setSeats] = useState<number | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  // What the server holds now; a save that stops halfway continues from here.
  const base = useRef(household);
  const savedDietary = useRef(new Map(dietary ?? []));
  const createdIds = useRef(new Map<string, string>());
  const identified = () =>
    draft.guests.map((g) => ({ ...g, id: g.id ?? createdIds.current.get(g.key) }));

  const change = (next: Draft) => {
    setDraft(next);
    props.onDirty(!same(next, initial));
  };
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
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
      if (text) await api(path, { method: 'PUT', body: { text, consentAttested: g.consent } });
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
    base.current = created;
    draft.guests.forEach((g, index) => {
      const id = created.guests[index]?.id;
      if (id) createdIds.current.set(g.key, id);
    });
    await saveDietary(identified());
    return api<HouseholdDto>(`${weddingPath(weddingId)}/households/${created.id}`);
  };

  const update = async (confirm: boolean): Promise<HouseholdDto> => {
    const path = `${weddingPath(weddingId)}/households/${base.current!.id}`;
    const stored = () => base.current!;
    const fields = householdBody(draft);
    const storedFields = householdBody({
      ...initial,
      name: stored().name,
      phone: stored().phoneE164 ?? '',
      email: stored().email ?? '',
      locale: stored().preferredLocale ?? 'auto',
      note: stored().note ?? '',
      plusOnes: stored().plusOnesAllowed,
      eventIds: stored().eventIds,
    });
    const patch = Object.fromEntries(
      Object.entries(fields).filter(
        ([key, value]) =>
          value !== undefined && !same(value, storedFields[key as keyof typeof storedFields]),
      ),
    ) as Omit<UpdateHouseholdInput, 'version'>;
    if (Object.keys(patch).length > 0) {
      base.current = await api<HouseholdDto>(path, {
        method: 'PATCH',
        body: { ...patch, version: stored().version, confirm },
      });
    }
    for (const g of identified()) {
      const existing = stored().guests.find((x) => x.id === g.id);
      if (!g.id) {
        const known = new Set(stored().guests.map((x) => x.id));
        base.current = await api<HouseholdDto>(`${path}/guests`, {
          method: 'POST',
          body: guestBody(g),
        });
        const added = stored().guests.find((x) => !known.has(x.id));
        if (added) createdIds.current.set(g.key, added.id);
      } else if (existing && !sameGuest(g, existing)) {
        base.current = await api<HouseholdDto>(`${weddingPath(weddingId)}/guests/${g.id}`, {
          method: 'PATCH',
          body: { ...guestBody(g), householdVersion: stored().version },
        });
      }
    }
    const kept = new Set(identified().map((g) => g.id));
    for (const gone of stored().guests.filter((g) => !kept.has(g.id))) {
      await api(`${weddingPath(weddingId)}/guests/${gone.id}?confirm=${confirm}`, {
        method: 'DELETE',
      });
      base.current = { ...stored(), guests: stored().guests.filter((g) => g.id !== gone.id) };
    }
    await saveDietary(identified());
    return api<HouseholdDto>(path);
  };

  const save = useMutation({
    meta: { silent: true },
    mutationFn: (confirm: boolean) => (base.current ? update(confirm) : create()),
    onMutate: () => {
      setProblem(null);
      props.onBusy(true);
    },
    onSettled: () => props.onBusy(false),
    onSuccess: (next) => {
      store(next);
      props.onDirty(false);
      toast({ message: household ? common('saved') : t('form.added', { name: next.name }) });
      props.onDone(next);
    },
    onError: async (error) => {
      void refresh();
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        setSeats((error.details as { seats?: number } | undefined)?.seats ?? 0);
        return;
      }
      setProblem(error);
      // The field the server refused may be far below the button that was pressed.
      if (error instanceof ApiError && error.code === 'validation_failed') focusInvalid();
      if (error instanceof ApiError && error.code === 'stale_version' && base.current) {
        base.current = await api<HouseholdDto>(
          `${weddingPath(weddingId)}/households/${base.current.id}`,
        );
      }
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
    if (!save.isPending) save.mutate(false);
  };

  const fieldProblem = (path: string) =>
    problem instanceof ApiError &&
    problem.code === 'validation_failed' &&
    (problem.details as { path: string }[] | undefined)?.some((d) => d.path === path);

  return (
    <form id={formId} onSubmit={submit} method="post" noValidate className="grid gap-5">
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
                onClick={() =>
                  set(
                    'guests',
                    draft.guests.filter((g) => g.key !== guest.key),
                  )
                }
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
        className="-mt-2 justify-self-start"
        size="sm"
        icon={Plus}
        onClick={() => {
          const key = `new-${nextKey.current++}`;
          set('guests', [...draft.guests, blankGuest(key, draft.guests.at(-1))]);
          requestAnimationFrame(() => {
            const inputs = document
              .getElementById(formId)
              ?.querySelectorAll<HTMLInputElement>('fieldset input[autocapitalize="words"]');
            inputs?.[inputs.length - 2]?.focus();
          });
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
              ...LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value].name })),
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
        open={seats !== null}
        onOpenChange={(open) => !open && setSeats(null)}
        title={t('seatedTitle')}
        description={t('seatedBody', { seats: seats ?? 0 })}
        confirmLabel={t('form.saveAnyway')}
        onConfirm={() => save.mutateAsync(true)}
      />
    </form>
  );
}
