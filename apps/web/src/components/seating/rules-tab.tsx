'use client';

import { Pencil, Trash2, TriangleAlert, Users, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import type { RuleMember, RuleType } from '@wp/core/seating';
import { UpgradeLink } from '@/components/billing/plan-link';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { SearchInput } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { useToast } from '@/components/ui/toast';
import { groupGuests } from '@/lib/floor/guest-list';
import { fullName, violationsOf } from '@/lib/floor/scene';
import { useEditor, useElementName, useEngine } from './context';

const keyOf = (member: RuleMember) =>
  'guestId' in member ? `g:${member.guestId}` : `h:${member.householdId}`;

export function useMemberName(): (member: RuleMember) => string {
  const guests = useEngine((s) => s.guests);
  const households = useEngine((s) => s.households);
  return (member) => {
    if ('householdId' in member) return households[member.householdId] ?? '—';
    const guest = guests[member.guestId];
    return guest ? fullName(guest) : '—';
  };
}

export function useViolations() {
  const rules = useEngine((s) => s.rules);
  const guests = useEngine((s) => s.guests);
  const assignments = useEngine((s) => s.assignments);
  return useMemo(() => violationsOf(rules, guests, assignments), [rules, guests, assignments]);
}

/** "Стіл 3: Роман і Павло мають сидіти окремо" */
export function useViolationText(): (ruleId: string) => string {
  const t = useTranslations('seating.rules');
  const rules = useEngine((s) => s.rules);
  const elements = useEngine((s) => s.elements);
  const violations = useViolations();
  const name = useMemberName();
  const elementName = useElementName();
  const locale = useLocale();
  return (ruleId) => {
    const rule = rules[ruleId];
    const violation = violations.find((v) => v.ruleId === ruleId);
    if (!rule || !violation) return '';
    const tables = [...new Set(violation.seats.map((s) => s.elementId))]
      .flatMap((id) => elements[id] ?? [])
      .map(elementName)
      .join(', ');
    const members = new Intl.ListFormat(locale, { type: 'conjunction' }).format(
      rule.members.map(name),
    );
    return t(rule.type === 'apart' ? 'brokenApart' : 'brokenTogether', { tables, members });
  };
}

function RuleForm({
  initial,
  ruleId,
  onClose,
}: {
  initial: { type: RuleType; members: readonly RuleMember[] };
  ruleId?: string;
  onClose: () => void;
}) {
  const t = useTranslations('seating.rules');
  const { engine } = useEditor();
  const guests = useEngine((s) => s.guests);
  const households = useEngine((s) => s.households);
  const [type, setType] = useState<RuleType>(initial.type);
  const [members, setMembers] = useState<readonly RuleMember[]>(initial.members);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  // The rule as it was opened: saving over a later one would undo a co-editor unseen.
  const [revision] = useState(() => (ruleId ? engine.state.rules[ruleId]?.revision : undefined));
  const name = useMemberName();
  const locale = useLocale();
  const chosen = new Set(members.map(keyOf));

  const options = useMemo(() => {
    if (query.trim() === '') return [];
    return groupGuests(guests, households, () => true, locale, query)
      .flatMap((group): RuleMember[] => [
        ...(group.members.length > 1 ? [{ householdId: group.householdId }] : []),
        ...group.members.map((g) => ({ guestId: g.id })),
      ])
      .slice(0, 12);
  }, [guests, households, locale, query]);

  const save = async () => {
    setSaving(true);
    const saved = await engine.saveRule({ type, members: [...members] }, ruleId, revision);
    setSaving(false);
    // A refused edit shows the other version instead; a new rule stays to be saved again.
    if (saved || ruleId) onClose();
  };

  return (
    <div className="grid gap-3 rounded-l border border-line-strong p-3">
      <Segmented
        block
        label={t('type')}
        value={type}
        onValueChange={setType}
        options={[
          { value: 'apart', label: t('apart') },
          { value: 'together', label: t('together') },
        ]}
      />
      {members.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {members.map((member) => (
            <li
              key={keyOf(member)}
              className="flex items-center gap-1 rounded-full bg-surface-sunken pl-2.5 text-small"
            >
              {name(member)}
              <button
                type="button"
                aria-label={t('removeMember', { name: name(member) })}
                onClick={() => setMembers(members.filter((m) => keyOf(m) !== keyOf(member)))}
                className="flex size-7 items-center justify-center rounded-full hover:bg-line max-md:size-11"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <SearchInput
        aria-label={t('addMember')}
        placeholder={t('addMember')}
        value={query}
        onValueChange={setQuery}
      />
      {options.length > 0 ? (
        <ul className="grid">
          {options
            .filter((member) => !chosen.has(keyOf(member)))
            .map((member) => (
              <li key={keyOf(member)}>
                <button
                  type="button"
                  onClick={() => {
                    setMembers([...members, member]);
                    setQuery('');
                  }}
                  className="flex min-h-9 w-full items-center gap-2 rounded-m px-2 text-left hover:bg-surface-sunken max-md:min-h-11"
                >
                  {'householdId' in member ? (
                    <Users size={14} aria-hidden="true" className="text-text-muted" />
                  ) : null}
                  {name(member)}
                </button>
              </li>
            ))}
        </ul>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="quiet" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={members.length < 2}
          loading={saving}
          onClick={() => void save()}
        >
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

export function RulesTab() {
  const t = useTranslations('seating.rules');
  const { engine, canSeat } = useEditor();
  const rules = useEngine((s) => s.rules);
  const available = useEngine((s) => s.limits.seatingRules);
  const violations = useViolations();
  const violationText = useViolationText();
  const name = useMemberName();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const list = Object.values(rules);
  const broken = new Set(violations.map((v) => v.ruleId));
  // Removed by a co-editor while it was open here: the form goes, and that has to be said.
  const gone = editing !== null && editing !== 'new' && !rules[editing];
  const toast = useToast();
  const notice = useTranslations('seating.notice');
  useEffect(() => {
    if (gone) toast({ id: 'rules-conflict', message: notice('rulesConflict') });
  }, [gone, toast, notice]);

  if (!available) {
    return (
      <div className="grid gap-2 px-2 py-3">
        <p className="font-display text-display-s">{t('upsellTitle')}</p>
        <p className="text-small text-text-secondary">{t('upsellBody')}</p>
        <UpgradeLink from="seating" />
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      {list.length === 0 && editing === null ? (
        <p className="px-2 py-1 text-small text-text-muted">{t('empty')}</p>
      ) : null}
      <ul className="grid">
        {list.map((rule) =>
          editing === rule.id ? (
            <li key={rule.id} className="py-1">
              <RuleForm initial={rule} ruleId={rule.id} onClose={() => setEditing(null)} />
            </li>
          ) : (
            <li key={rule.id} className="flex items-start gap-1 border-b border-line py-2 pl-2">
              <span className="min-w-0 flex-1">
                <span className="block text-caption text-text-muted">{t(rule.type)}</span>
                <span className="block break-words">{rule.members.map(name).join(', ')}</span>
                {broken.has(rule.id) ? (
                  <span className="mt-1 flex items-start gap-1.5 text-caption text-danger">
                    <TriangleAlert size={14} aria-hidden="true" className="mt-px shrink-0" />
                    {violationText(rule.id)}
                  </span>
                ) : null}
              </span>
              {canSeat ? (
                <>
                  <IconButton
                    size="sm"
                    icon={Pencil}
                    label={t('edit')}
                    onClick={() => setEditing(rule.id)}
                  />
                  <IconButton
                    size="sm"
                    icon={Trash2}
                    label={t('delete')}
                    onClick={() => void engine.removeRule(rule.id)}
                  />
                </>
              ) : null}
            </li>
          ),
        )}
      </ul>
      {editing === 'new' ? (
        <RuleForm initial={{ type: 'apart', members: [] }} onClose={() => setEditing(null)} />
      ) : canSeat ? (
        <Button size="sm" className="justify-self-start" onClick={() => setEditing('new')}>
          {t('add')}
        </Button>
      ) : null}
    </div>
  );
}
