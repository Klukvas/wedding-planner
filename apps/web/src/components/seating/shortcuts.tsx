'use client';

import { useTranslations } from 'next-intl';
import { Dialog } from '@/components/ui/dialog';
import { useEditor, useEngine } from './context';

const GROUPS = {
  tools: [
    ['select', 'V'],
    ['hand', 'H'],
    ['round', 'O'],
    ['rect', 'R'],
    ['banquet', 'B'],
    ['text', 'T'],
    ['snap', 'S'],
    ['grid', 'G'],
  ],
  edit: [
    ['undo', '⌘/Ctrl Z'],
    ['redo', '⇧ ⌘/Ctrl Z'],
    ['duplicate', '⌘/Ctrl D'],
    ['copy', '⌘/Ctrl C, V'],
    ['all', '⌘/Ctrl A'],
    ['lock', '⌘/Ctrl L'],
    ['delete', 'Delete'],
    ['nudge', '← ↑ → ↓'],
    ['nudgeFar', '⇧ ← ↑ → ↓'],
    ['escape', 'Esc'],
  ],
  view: [
    ['zoom', '+ −'],
    ['fit', '0'],
    ['actual', '1'],
    ['pan', 'Space'],
    ['help', '?'],
  ],
} as const;

/** Keys that need the right to change the hall, or to change anything at all. */
const BUILD = new Set([
  'round',
  'rect',
  'banquet',
  'text',
  'snap',
  'duplicate',
  'copy',
  'all',
  'lock',
  'delete',
  'nudge',
  'nudgeFar',
]);
const WRITE = new Set(['undo', 'redo']);

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('seating.shortcuts');
  const { canBuild } = useEditor();
  const canWrite = useEngine((s) => s.canWrite);
  // Only the keys that do something on this plan and this screen.
  const groups = (Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map((group) => ({
    group,
    keys: GROUPS[group].filter(
      ([action]) => (canBuild || !BUILD.has(action)) && (canWrite || !WRITE.has(action)),
    ),
  }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('title')}>
      <div className="grid max-h-[60dvh] gap-4 overflow-y-auto" tabIndex={0}>
        {groups.map(({ group, keys: shown }) => (
          <section key={group}>
            <h3 className="text-small font-medium">{t(`groups.${group}`)}</h3>
            <dl className="mt-1">
              {shown.map(([action, keys]) => (
                <div
                  key={action}
                  className="flex justify-between gap-4 border-t border-line py-1.5"
                >
                  <dt className="text-text-secondary">{t(`actions.${action}`)}</dt>
                  <dd>
                    <kbd className="font-ui text-small whitespace-nowrap">{keys}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
