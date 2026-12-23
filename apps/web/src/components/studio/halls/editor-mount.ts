import type { HallDto } from '@wp/core/contracts/halls';
import type { ComponentType } from 'react';

export interface HallEditorProps {
  studioId: string;
  hall: HallDto;
}

/**
 * Mounting point of the template editor: assign the hall editor (components/seating with a
 * template adapter that saves through PATCH /studios/{id}/halls/{hallId}). While it is null the
 * list offers no "edit" and the route answers 404.
 */
export const HallEditor = null as ComponentType<HallEditorProps> | null;
