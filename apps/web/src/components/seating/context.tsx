'use client';

import type { ElementDto } from '@wp/core/contracts/floor';
import { isTableType } from '@wp/core/floor';
import { useTranslations } from 'next-intl';
import { createContext, useContext, type RefObject } from 'react';
import { useStore } from 'zustand';
import type { EngineState, FloorEngine } from '@/lib/floor/engine';
import type { UiState, UiStore } from '@/lib/floor/ui-store';
import type { Target } from '@/lib/floor/seating-actions';
import type { SeatRef } from '@wp/core/seating';
import type { CanvasHandle } from './canvas/floor-canvas';

export interface EditorActions {
  /** Seats guests and says what happened. True when somebody moved. */
  seat: (
    guestIds: readonly string[],
    target: Target,
    /** Where they sat when picked up. */
    seen?: Record<string, SeatRef | null>,
  ) => boolean;
  unseat: (guestIds: readonly string[], seen?: Record<string, SeatRef | null>) => void;
  /** Starts a drag of guests from a list or a chair. */
  dragGuests: (
    carry: { guestIds: string[]; label: string; householdId?: string; fromSeat?: boolean },
    event: { clientX: number; clientY: number; pointerId: number },
    /** Called when the pointer was released without having moved. */
    onTap?: () => void,
  ) => void;
  /** Selects a table and brings it into view. */
  show: (elementId: string) => void;
  announce: (message: string) => void;
}

export interface EditorContextValue {
  engine: FloorEngine;
  ui: UiStore;
  actions: EditorActions;
  canvas: RefObject<CanvasHandle | null>;
  phone: boolean;
  /** Width below the tablet breakpoint of the cabinet: the guest panel is a sheet. */
  compact: boolean;
  /** Reshaping the hall is possible here and now. */
  canBuild: boolean;
  /** Seating guests is possible here and now. */
  canSeat: boolean;
}

export const EditorContext = createContext<EditorContextValue | null>(null);

export function useEditor(): EditorContextValue {
  const value = useContext(EditorContext);
  if (!value) throw new Error('useEditor needs the seating editor');
  return value;
}

export function useEngine<T>(select: (state: EngineState) => T): T {
  return useStore(useEditor().engine.store, select);
}

export function useUi<T>(select: (state: UiState) => T): T {
  return useStore(useEditor().ui, select);
}

/** "Стіл 7", "Танцмайданчик": how an element is called in sentences. */
export function useElementName(): (element: ElementDto) => string {
  const t = useTranslations('seating');
  return (element) => {
    if (isTableType(element.type)) {
      return element.tableLabel
        ? t('tableN', { number: element.tableLabel })
        : t(`types.${element.type}`);
    }
    return element.text || t(`types.${element.type}`);
  };
}
