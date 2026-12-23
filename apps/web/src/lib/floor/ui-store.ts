/** What one person is doing in the editor; nothing here is saved. */
import type { ElementType } from '@wp/core/floor';
import type { AutoseatProposalDto } from '@wp/core/contracts/seating';
import type { VersionPreviewDto } from '@wp/core/contracts/floor';
import type { SeatRef } from '@wp/core/seating';
import { createStore } from 'zustand/vanilla';

export type Tool = 'select' | 'hand' | ElementType;
export type PanelTab = 'unseated' | 'all' | 'rules';

/** Guests picked up to be put down by a tap or a click. */
export interface Carry {
  guestIds: string[];
  /** Set when a whole household was picked up. */
  householdId?: string;
  /** Where they sat when picked up: a partner who seats them meanwhile wins. */
  seen?: Record<string, SeatRef | null>;
}

export interface UiState {
  tool: Tool;
  selection: string[];
  snap: boolean;
  grid: boolean;
  tab: PanelTab;
  carry: Carry | null;
  /** The chair whose chooser is open. */
  seat: SeatRef | null;
  proposal: AutoseatProposalDto | null;
  preview: VersionPreviewDto | null;
  list: boolean;
  /** Narrow screens: the guest panel as a sheet. */
  guestsOpen: boolean;
}

export const createUiStore = () =>
  createStore<UiState>(() => ({
    tool: 'select',
    selection: [],
    snap: true,
    grid: true,
    tab: 'unseated',
    carry: null,
    seat: null,
    proposal: null,
    preview: null,
    list: false,
    guestsOpen: false,
  }));

export type UiStore = ReturnType<typeof createUiStore>;
