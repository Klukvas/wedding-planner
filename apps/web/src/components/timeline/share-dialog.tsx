'use client';

import { useQueryClient } from '@tanstack/react-query';
import type {
  RoleShareDraft,
  SharePreviewDto,
  TimelineShareRole,
  TimelineShareDto,
} from '@wp/core/contracts/timeline';
import {
  TIMELINE_SHARE_BLOCKS,
  TIMELINE_SHARE_ROLES,
  validShareSelection,
} from '@wp/core/timeline';
import { useTranslations } from 'next-intl';
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import type { ShareSettings } from '@/i18n/timeline-messages';
import { ApiError } from '@/lib/api/client';
import { type ContactList, dayPlanWrite, uncertainResult } from '@/lib/query/day-plan';
import { useErrorText } from '@/lib/query/use-error-text';
import { ContactDialog } from './contact-dialog';
import { missingChoice, type ContactEvent } from './contact-model';
import { useContacts } from './contact-queries';
import { creationAttempt } from './creation';
import { useDialogSave } from './dialog-save';
import { LoadingRows, QueryError } from './query-state';
import { forRole, recoveryCheck, reviewedShare, toggleBlock, vanishedPick } from './share-model';
import { SharePreview } from './share-preview';

export function ShareDialog({
  weddingId,
  events,
  sharing,
  onClose,
  onCreated,
}: {
  weddingId: string;
  events: ContactEvent[];
  sharing: ShareSettings;
  onClose: () => void;
  onCreated: (link: TimelineShareDto) => void;
}) {
  const t = useTranslations('timeline.shares');
  const people = useTranslations('timeline.contacts');
  const common = useTranslations('common');
  const errorText = useErrorText();
  const client = useQueryClient();
  const contacts = useContacts(weddingId);
  const list = contacts.data;
  const path = `/weddings/${weddingId}/timeline/shares`;
  const [requestId] = useState(creationAttempt);
  const [draft, setDraft] = useState(() => forRole('host', people('roles.host'), null));
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<SharePreviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [tried, setTried] = useState(false);
  const [loading, setLoading] = useState(false);
  const [recovered, setRecovered] = useState<TimelineShareDto | null>(null);
  const uncertain = useRef(false);
  const { saving, busy, run } = useDialogSave();
  const request = useRef<AbortController | null>(null);
  const start = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const picking = draft.blocks.includes('contacts');
  const eventGone = missingChoice(draft.eventId, events);
  const valid = validShareSelection(draft.blocks, draft.contactIds);

  useLayoutEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [draft],
  );
  useEffect(() => {
    start.current?.closest('[role="dialog"]')?.scrollTo(0, 0);
    start.current?.focus({ preventScroll: true });
  }, [preview]);

  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);

  function change(patch: Partial<RoleShareDraft>) {
    if (busy()) return;
    request.current?.abort();
    request.current = null;
    setLoading(false);
    setError(null);
    setPreview(null);
    setChanged(false);
    setDraft({ ...draft, ...patch });
  }

  async function review(event: FormEvent) {
    event.preventDefault();
    if (request.current || busy()) return;
    setTried(true);
    if (!draft.label.trim()) {
      label.current?.focus();
      return;
    }
    if (!valid || eventGone) return;
    await loadPreview(false);
  }

  function missingSelection(
    current = client.getQueryData<ContactList>(['day-contacts', weddingId]),
  ) {
    setLoading(false);
    setError(t('missing'));
    setPreview(null);
    setDraft({
      ...draft,
      contactIds: draft.contactIds.filter((id) => !missingChoice(id, current?.contacts)),
    });
  }

  async function loadPreview(replacing: boolean) {
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await dayPlanWrite<SharePreviewDto>(client, weddingId, `${path}/preview`, {
        method: 'POST',
        body: { ...draft, label: draft.label.trim() },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setPreview(result);
        setChanged(replacing);
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      setPreview(null);
      if (failure instanceof ApiError && failure.code === 'not_found') {
        missingSelection();
      } else {
        setError(
          failure instanceof ApiError && failure.code === 'validation_failed'
            ? t('past')
            : errorText(failure),
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setLoading(false);
      }
    }
  }

  async function create() {
    if (busy() || !preview) return;
    setChanged(false);
    setError(null);
    const body = { ...draft, label: draft.label.trim() };
    await run(
      async () => {
        const link = await dayPlanWrite<TimelineShareDto>(client, weddingId, path, {
          method: 'POST',
          body: reviewedShare(draft, preview, requestId(body)),
        });
        const check = uncertain.current
          ? await recoveryCheck(preview, () =>
              dayPlanWrite<SharePreviewDto>(client, weddingId, `${path}/preview`, {
                method: 'POST',
                body,
              }),
            )
          : null;
        return { link, check };
      },
      ({ link, check }) => {
        if (!check) return onCreated(link);
        setRecovered(link);
        setPreview(check.preview);
        if (check.error) setError(errorText(check.error));
      },
      async (failure) => {
        if (failure instanceof ApiError && failure.code === 'stale_version') {
          const current = client.getQueryData<ContactList>(['day-contacts', weddingId]);
          if (draft.contactIds.some((id) => missingChoice(id, current?.contacts)))
            missingSelection(current);
          else await loadPreview(true);
        } else if (failure instanceof ApiError && failure.code === 'not_found') {
          missingSelection();
        } else if (failure instanceof ApiError && failure.code === 'validation_failed') {
          setPreview(null);
          setError(t('past'));
        } else if (failure instanceof ApiError && failure.code === 'limit_reached') {
          setError(t('limit'));
        } else if (uncertainResult(failure)) {
          uncertain.current = true;
          setError(t('uncertain'));
        } else {
          setError(errorText(failure));
        }
      },
    );
  }

  const onList = useEffectEvent((current: ContactList | undefined) => {
    if (vanishedPick(draft.contactIds, current, Boolean(recovered) || busy())) {
      missingSelection(current);
    }
  });
  // A person removed elsewhere leaves the draft when the list says so.
  useEffect(
    () =>
      client.getQueryCache().subscribe(({ type, query }) => {
        const [key, wedding, ...rest] = query.queryKey;
        if (type === 'updated' && key === 'day-contacts' && wedding === weddingId && !rest.length) {
          onList(query.state.data as ContactList | undefined);
        }
      }),
    [client, weddingId],
  );

  const close = () => {
    if (recovered) onCreated(recovered);
    else if (!busy()) onClose();
  };
  return (
    <Dialog
      open
      size={preview ? 'wide' : 'default'}
      onOpenChange={(open) => !open && close()}
      title={t(preview ? 'previewTitle' : 'new')}
    >
      <div ref={start} tabIndex={-1} className="outline-none">
        {recovered ? (
          <div className="grid grid-cols-1 gap-4">
            <InlineError>{t('recovered')}</InlineError>
            {preview ? (
              <SharePreview key={preview.fingerprint} preview={preview} sharing={sharing} />
            ) : null}
            {error ? <InlineError ref={alert}>{error}</InlineError> : null}
            <div className="flex md:justify-end">
              <Button variant="primary" onClick={close}>
                {common('close')}
              </Button>
            </div>
          </div>
        ) : preview ? (
          <div className="grid grid-cols-1 gap-4">
            {changed ? <InlineError>{t('stale')}</InlineError> : null}
            <SharePreview key={preview.fingerprint} preview={preview} sharing={sharing} />
            {error ? <InlineError ref={alert}>{error}</InlineError> : null}
            <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
              <Button disabled={saving} onClick={() => change({})}>
                {common('back')}
              </Button>
              <Button variant="primary" loading={saving} onClick={() => void create()}>
                {t('create')}
              </Button>
            </div>
          </div>
        ) : (
          <form
            noValidate
            onSubmit={(event) => void review(event)}
            method="post"
            className="grid grid-cols-1 gap-4"
          >
            <Field label={t('role')} className="grid-cols-1">
              <Select
                value={draft.role}
                options={TIMELINE_SHARE_ROLES.map((role) => ({
                  value: role,
                  label: people(`roles.${role}`),
                }))}
                onValueChange={(value) => {
                  const role = value as TimelineShareRole;
                  const custom =
                    draft.label.trim() && draft.label !== people(`roles.${draft.role}`);
                  change(
                    forRole(
                      role,
                      custom ? draft.label : people(`roles.${role}`),
                      draft.eventId ?? null,
                    ),
                  );
                }}
              />
            </Field>
            <Field
              label={t('label')}
              hint={t('labelHint')}
              required
              error={tried && !draft.label.trim() ? t('labelMissing') : undefined}
            >
              <Input
                ref={label}
                value={draft.label}
                maxLength={80}
                onChange={(event) => change({ label: event.target.value })}
              />
            </Field>
            <Field
              label={t('event')}
              className="grid-cols-1"
              error={eventGone && people('eventGone')}
            >
              <Select
                value={eventGone ? '' : (draft.eventId ?? 'all')}
                placeholder={t('chooseEvent')}
                onValueChange={(value) => change({ eventId: value === 'all' ? null : value })}
                options={[
                  { value: 'all', label: t('allEvents') },
                  ...events.map((event) => ({
                    value: event.id,
                    label: `${event.name} · ${event.date}`,
                  })),
                ]}
              />
            </Field>
            <fieldset className="min-w-0">
              <legend className="text-small text-text-secondary">{t('blocks')}</legend>
              {TIMELINE_SHARE_BLOCKS.map((block) => (
                <Checkbox
                  key={block}
                  className="min-h-11"
                  label={t(`block.${block}`)}
                  checked={draft.blocks.includes(block)}
                  onChange={() => change(toggleBlock(draft, block))}
                />
              ))}
              <p className="text-small text-text-muted">{t('visibility')}</p>
            </fieldset>
            {picking ? (
              <fieldset className="min-w-0">
                <legend className="mb-2 text-small text-text-secondary">{t('pick')}</legend>
                {contacts.isError ? <QueryError query={contacts} /> : null}
                {!list && contacts.isPending ? <LoadingRows /> : null}
                {list && !list.contacts.length && list.canWrite ? (
                  <Button onClick={() => setAdding(true)}>{people('add')}</Button>
                ) : null}
                <div className="max-h-64 divide-y divide-line overflow-y-auto px-1">
                  {list?.contacts.map((contact) => (
                    <Checkbox
                      key={contact.id}
                      className="min-h-11 wrap-anywhere"
                      label={contact.name}
                      hint={`${people(`roles.${contact.role}`)} · ${contact.phoneE164 ?? people('noPhone')}`}
                      checked={draft.contactIds.includes(contact.id)}
                      onChange={(event) =>
                        change({
                          contactIds: event.target.checked
                            ? [...draft.contactIds, contact.id]
                            : draft.contactIds.filter((id) => id !== contact.id),
                        })
                      }
                    />
                  ))}
                </div>
              </fieldset>
            ) : null}
            {error ? <InlineError ref={alert}>{error}</InlineError> : null}
            {!valid ? (
              <p className="text-small text-text-muted">
                {t(picking ? 'needContact' : 'needBlock')}
              </p>
            ) : null}
            <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
              <Button onClick={close}>{common('cancel')}</Button>
              <Button
                type="submit"
                variant="primary"
                loading={loading || saving}
                disabled={!valid || eventGone || saving}
              >
                {t('preview')}
              </Button>
            </div>
          </form>
        )}
      </div>
      {adding && list?.canWrite ? (
        <ContactDialog
          weddingId={weddingId}
          list={list}
          editing={{}}
          events={events}
          onClose={() => setAdding(false)}
          onReload={() => setAdding(false)}
        />
      ) : null}
    </Dialog>
  );
}
