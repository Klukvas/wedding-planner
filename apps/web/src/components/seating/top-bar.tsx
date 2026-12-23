'use client';

import {
  ArrowLeft,
  Check,
  ChevronDown,
  Circle,
  CloudOff,
  Columns3,
  Grid2x2,
  Hand,
  History,
  Keyboard,
  List,
  Magnet,
  Maximize,
  MousePointer2,
  RectangleHorizontal,
  Redo2,
  Shapes,
  Square,
  Type,
  Undo2,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ComponentProps } from 'react';
import type { ElementType } from '@wp/core/floor';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { IconButton } from '@/components/ui/icon-button';
import { Menu, MenuItem, MenuLabel } from '@/components/ui/menu';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { seatingCounters } from '@wp/core/seating';
import type { Tool } from '@/lib/floor/ui-store';
import { useEditor, useEngine, useUi } from './context';

export interface EventChoice {
  id: string;
  name: string;
}

export interface TopBarProps {
  backHref: string;
  /** Leaves through here while a change is still on its way. */
  onBack: () => void;
  title: string;
  events: readonly EventChoice[];
  eventId: string;
  onEventChange: (id: string) => void;
  onVersions?: () => void;
  onAutoseat?: () => void;
  autoseatBusy: boolean;
  onHelp: () => void;
  /** False while the hall is empty: the drawing tools have nothing to act on yet. */
  hasPlan: boolean;
}

const EXTRA_TABLES: ElementType[] = ['t', 'u'];
const FIXTURES: ElementType[] = ['stage', 'dance_floor', 'bar', 'column'];

const LINK_STATE = {
  offline: 'offline',
  server: 'waiting',
  busy: 'waiting',
  signed_out: 'signedOut',
  no_access: 'failed',
} as const;

export function SaveStatus({ className }: { className?: string }) {
  const t = useTranslations('seating.save');
  const pending = useEngine((s) => s.pending);
  const link = useEngine((s) => s.link);
  const failed = useEngine((s) => s.failed);
  const state =
    link !== 'ok' ? LINK_STATE[link] : pending > 0 ? 'saving' : failed ? 'failed' : 'saved';
  const trouble = state !== 'saved' && state !== 'saving';
  return (
    <p
      role="status"
      data-testid="save-status"
      data-state={state}
      className={cx(
        'flex min-w-0 items-center gap-1.5 text-caption whitespace-nowrap',
        trouble ? 'text-danger' : 'text-text-muted',
        className,
      )}
    >
      {state === 'saving' ? <Spinner /> : null}
      {state === 'saved' ? <Check size={14} aria-hidden="true" /> : null}
      {trouble ? <CloudOff size={14} aria-hidden="true" /> : null}
      <span className="truncate">{t(state)}</span>
    </p>
  );
}

/** "132 з 150 за столами" */
export function useSeatedSummary() {
  const elements = useEngine((s) => s.elements);
  const guests = useEngine((s) => s.guests);
  const assignments = useEngine((s) => s.assignments);
  const all = Object.values(guests);
  const counters = seatingCounters({
    elements: Object.values(elements),
    guests: all,
    assignments: Object.values(assignments),
  });
  const coming = all.filter((g) => g.rsvp !== 'declined').length;
  return { ...counters, coming, seated: coming - counters.unseated };
}

function ToolButton({
  tool,
  icon,
  label,
  shortcut,
}: {
  tool: Tool;
  icon: LucideIcon;
  label: string;
  shortcut?: string;
}) {
  const { ui } = useEditor();
  const active = useUi((s) => s.tool === tool);
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <IconButton
        icon={icon}
        label={label}
        active={active}
        onClick={() => ui.setState({ tool: active ? 'select' : tool })}
      />
    </Tooltip>
  );
}

const Divider = () => <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-line-strong" />;

export function TopBar(props: TopBarProps) {
  const t = useTranslations('seating');
  const pending = useEngine((s) => s.pending);
  const onNavigate: ComponentProps<typeof Link>['onNavigate'] = (event) => {
    if (pending === 0 && navigator.onLine) return;
    event.preventDefault();
    props.onBack();
  };
  const eventName = props.events.find((e) => e.id === props.eventId)?.name;
  const { engine, ui, canBuild, phone, canvas } = useEditor();
  const snap = useUi((s) => s.snap);
  const grid = useUi((s) => s.grid);
  const list = useUi((s) => s.list);
  const tool = useUi((s) => s.tool);
  const canUndo = useEngine((s) => s.canUndo);
  const canRedo = useEngine((s) => s.canRedo);
  const canWrite = useEngine((s) => s.canWrite);
  const { seated, coming } = useSeatedSummary();
  const listLabel = list ? t('toolbar.showPlan') : t('toolbar.showList');
  const listButton = (
    <IconButton
      icon={List}
      label={listLabel}
      active={list}
      onClick={() => ui.setState({ list: !list, carry: null, seat: null })}
    />
  );
  // A hall template belongs to no event.
  const eventSelect =
    props.events.length === 0 ? null : (
      <Select
        aria-label={t('event')}
        className="max-w-56 min-w-36 shrink-0"
        value={props.eventId}
        onValueChange={props.onEventChange}
        options={props.events.map((e) => ({ value: e.id, label: e.name }))}
      />
    );

  if (phone) {
    return (
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-1">
        <Link
          href={props.backHref}
          onNavigate={onNavigate}
          aria-label={t('toolbar.back')}
          className="flex size-11 shrink-0 items-center justify-center rounded-m"
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </Link>
        <div className="relative flex h-full min-w-0 flex-1 flex-col justify-center rounded-m has-focus-visible:outline-2 has-focus-visible:outline-focus">
          <h1 className={props.events.length ? 'sr-only' : 'truncate text-body-touch font-medium'}>
            {props.title}
          </h1>
          {props.events.length > 1 ? (
            <>
              <p aria-hidden="true" className="flex items-center gap-1 text-body-touch font-medium">
                <span className="truncate">{eventName}</span>
                <ChevronDown size={14} className="shrink-0" />
              </p>
              {/* Covers both lines, so that the touch target is the full height of the header. */}
              <select
                aria-label={t('event')}
                value={props.eventId}
                onChange={(event) => props.onEventChange(event.target.value)}
                className="absolute inset-0 w-full appearance-none opacity-0"
              >
                {props.events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <p className="truncate text-body-touch font-medium">{props.events[0]?.name}</p>
          )}
          {engine.adapter.seating ? (
            <p className="truncate text-caption text-text-muted tabular-nums">
              {t('seatedOf', { seated, total: coming })}
            </p>
          ) : null}
        </div>
        {props.hasPlan ? (
          <>
            {listButton}
            <IconButton
              icon={Maximize}
              label={t('zoom.fit')}
              onClick={() => canvas.current?.fit()}
            />
          </>
        ) : null}
      </header>
    );
  }

  return (
    <header className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-b border-line bg-surface px-2 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      {/* Narrower than a wide screen, the drawing tools take a row of their own. */}
      <div className="flex h-14 min-w-0 items-center gap-2">
        <Tooltip content={t('toolbar.back')}>
          <Link
            href={props.backHref}
            onNavigate={onNavigate}
            aria-label={t('toolbar.back')}
            className="flex size-9 shrink-0 items-center justify-center rounded-m hover:bg-surface-sunken max-md:size-11 pointer-coarse:size-11"
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </Link>
        </Tooltip>
        <h1
          className={cx(
            'truncate font-display text-display-s',
            props.events.length > 0 && 'max-lg:sr-only',
          )}
        >
          {props.title}
        </h1>
        {eventSelect}
        <SaveStatus className="shrink-0 max-md:hidden" />
      </div>

      <div
        role="toolbar"
        aria-label={t('toolbar.label')}
        className="flex items-center justify-center gap-0.5 max-lg:order-last max-lg:col-span-2 max-lg:-mx-2 max-lg:justify-start max-lg:overflow-x-auto max-lg:border-t max-lg:border-line max-lg:px-2 max-lg:py-1 lg:h-14"
      >
        {props.hasPlan ? (
          <>
            <span className="contents">
              <ToolButton
                tool="select"
                icon={MousePointer2}
                label={t('toolbar.select')}
                shortcut="V"
              />
              <ToolButton tool="hand" icon={Hand} label={t('toolbar.hand')} shortcut="H" />
              {canBuild ? <Divider /> : null}
            </span>
            {canBuild ? (
              <>
                <ToolButton tool="round" icon={Circle} label={t('types.round')} shortcut="O" />
                <ToolButton tool="rect" icon={Square} label={t('types.rect')} shortcut="R" />
                <ToolButton
                  tool="banquet"
                  icon={RectangleHorizontal}
                  label={t('types.banquet')}
                  shortcut="B"
                />
                <Menu
                  align="center"
                  trigger={
                    <IconButton
                      icon={Shapes}
                      label={t('toolbar.more')}
                      active={[...EXTRA_TABLES, ...FIXTURES].includes(tool as ElementType)}
                    />
                  }
                >
                  <MenuLabel>{t('toolbar.tables')}</MenuLabel>
                  {EXTRA_TABLES.map((type) => (
                    <MenuItem key={type} onSelect={() => ui.setState({ tool: type })}>
                      {t(`types.${type}`)}
                    </MenuItem>
                  ))}
                  <MenuLabel>{t('toolbar.fixtures')}</MenuLabel>
                  {FIXTURES.map((type) => (
                    <MenuItem
                      key={type}
                      icon={type === 'column' ? Columns3 : undefined}
                      onSelect={() => ui.setState({ tool: type })}
                    >
                      {t(`types.${type}`)}
                    </MenuItem>
                  ))}
                </Menu>
                <ToolButton tool="label" icon={Type} label={t('types.label')} shortcut="T" />
                <Divider />
                <Tooltip content={t('toolbar.snap')} shortcut="S">
                  <IconButton
                    icon={Magnet}
                    label={t('toolbar.snap')}
                    active={snap}
                    onClick={() => ui.setState({ snap: !snap })}
                  />
                </Tooltip>
              </>
            ) : null}
            <Tooltip content={t('toolbar.grid')} shortcut="G">
              <IconButton
                icon={Grid2x2}
                label={t('toolbar.grid')}
                active={grid}
                onClick={() => ui.setState({ grid: !grid })}
              />
            </Tooltip>
            {canWrite ? (
              <>
                <Divider />
                <Tooltip content={t('toolbar.undo')} shortcut="⌘Z">
                  <IconButton
                    icon={Undo2}
                    label={t('toolbar.undo')}
                    disabled={!canUndo}
                    onClick={() => engine.undo()}
                  />
                </Tooltip>
                <Tooltip content={t('toolbar.redo')} shortcut="⇧⌘Z">
                  <IconButton
                    icon={Redo2}
                    label={t('toolbar.redo')}
                    disabled={!canRedo}
                    onClick={() => engine.redo()}
                  />
                </Tooltip>
              </>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="flex items-center justify-end gap-1.5">
        {props.hasPlan ? (
          <>
            <Tooltip content={listLabel}>{listButton}</Tooltip>
            <span className="contents max-lg:hidden">
              <Tooltip content={t('shortcuts.title')} shortcut="?">
                <IconButton icon={Keyboard} label={t('shortcuts.title')} onClick={props.onHelp} />
              </Tooltip>
            </span>
            {props.onVersions ? (
              <>
                <span className="contents max-lg:hidden">
                  <Button size="sm" variant="quiet" icon={History} onClick={props.onVersions}>
                    {t('versions.button')}
                  </Button>
                </span>
                <span className="contents lg:hidden">
                  <IconButton
                    icon={History}
                    label={t('versions.button')}
                    onClick={props.onVersions}
                  />
                </span>
              </>
            ) : null}
            {props.onAutoseat ? (
              <Button
                size="sm"
                variant="primary"
                icon={WandSparkles}
                loading={props.autoseatBusy}
                onClick={props.onAutoseat}
              >
                <span className="max-lg:hidden">{t('autoseat.button')}</span>
                <span className="lg:hidden">{t('autoseat.short')}</span>
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </header>
  );
}
