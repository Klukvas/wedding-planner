'use client';

import type { WeddingMemberDto } from '@wp/core/contracts/team';
import type { HelperSection } from '@wp/core/policy';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { SectionChecks } from './section-checks';

export function HelperRow({
  member,
  note,
  onSave,
  onRemove,
}: {
  member: WeddingMemberDto;
  /** Why the sections cannot be changed here. */
  note?: string;
  /** Absent: access cannot be changed now. */
  onSave?: (sections: HelperSection[]) => Promise<unknown>;
  onRemove?: () => Promise<unknown>;
}) {
  const t = useTranslations('access');
  const common = useTranslations('common');
  const [draft, setDraft] = useState<HelperSection[] | null>(null);
  const [busy, setBusy] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);

  // Save and Cancel leave with the choices: focus goes back to what opened them.
  useEffect(() => {
    if (draft || !closed.current) return;
    closed.current = false;
    edit.current?.focus();
  }, [draft]);
  const close = () => {
    closed.current = true;
    setDraft(null);
  };

  const save = async () => {
    if (!draft || !onSave) return;
    setBusy(true);
    try {
      await onSave(draft);
      close();
    } catch {
      // Reported by the caller; the choice stays for another try.
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="grid gap-3 border-b border-line py-3">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-4">
        <div className="min-w-0 flex-1">
          <p className="font-medium wrap-anywhere">{member.name}</p>
          <p className="text-caption wrap-anywhere text-text-muted">{member.email}</p>
          <p className="mt-1 text-small text-text-secondary">
            {member.sections.length > 0
              ? member.sections.map((section) => t(`sections.${section}.label`)).join(' · ')
              : t('helpers.overviewOnly')}
          </p>
          {note ? <p className="text-caption text-text-muted">{note}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {onSave && !draft ? (
            <Button
              ref={edit}
              size="sm"
              onClick={() => setDraft(member.sections)}
              aria-label={t('helpers.editFor', { name: member.name })}
            >
              {t('helpers.edit')}
            </Button>
          ) : null}
          {onRemove ? (
            <ConfirmDialog
              trigger={
                <Button
                  size="sm"
                  variant="quiet"
                  aria-label={t('members.removeFor', { name: member.name })}
                >
                  {t('members.remove')}
                </Button>
              }
              title={t('members.removeTitle', { name: member.name })}
              description={t('members.removeBody')}
              confirmLabel={t('members.remove')}
              onConfirm={onRemove}
            />
          ) : null}
        </div>
      </div>
      {draft ? (
        <div className="grid gap-3">
          <SectionChecks
            legend={t('helpers.sectionsOf', { name: member.name })}
            value={draft}
            onChange={setDraft}
            disabled={busy}
          />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" loading={busy} onClick={() => void save()}>
              {common('save')}
            </Button>
            <Button size="sm" variant="quiet" disabled={busy} onClick={close}>
              {common('cancel')}
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
