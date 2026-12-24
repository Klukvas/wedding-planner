import { Controller, Delete, Get, HttpCode, Patch, Post, Put } from '@nestjs/common';
import {
  confirmQuerySchema,
  createEventSchema,
  eventParamsSchema,
  menuOptionInputSchema,
  menuParamsSchema,
  reorderEventsSchema,
  updateEventSchema,
  updateMenuOptionSchema,
  type EventDto,
  type EventListDto,
  type MenuOptionDto,
} from '@wp/core/contracts/events';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { EventsService } from './events.service.js';

type EventParams = z.output<typeof eventParamsSchema>;
type MenuParams = z.output<typeof menuParamsSchema>;
type Confirm = z.output<typeof confirmQuerySchema>;

/** Events describe the wedding itself: everyone on the team reads them, settings writes them. */
@Controller('weddings/:weddingId/events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @WeddingAccess('overview', 'read')
  @Get()
  async list(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() { wedding }: WeddingContext,
  ): Promise<EventListDto> {
    return { events: await this.events.list(wedding.id) };
  }

  @WeddingAccess('settings', 'write')
  @Post()
  create(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createEventSchema) body: z.output<typeof createEventSchema>,
  ): Promise<EventDto> {
    return this.events.create({ context, session }, body);
  }

  @WeddingAccess('settings', 'write')
  @Put('order')
  async reorder(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(reorderEventsSchema) body: z.output<typeof reorderEventsSchema>,
  ): Promise<EventListDto> {
    return { events: await this.events.reorder({ context, session }, body.eventIds) };
  }

  @WeddingAccess('settings', 'write')
  @Patch(':eventId')
  update(
    @ZodParams(eventParamsSchema) params: EventParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateEventSchema) body: z.output<typeof updateEventSchema>,
  ): Promise<EventDto> {
    return this.events.update({ context, session }, params.eventId, body);
  }

  @WeddingAccess('settings', 'write')
  @Delete(':eventId')
  @HttpCode(204)
  remove(
    @ZodParams(eventParamsSchema) params: EventParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(confirmQuerySchema) query: Confirm,
  ): Promise<void> {
    return this.events.remove({ context, session }, params.eventId, query.confirm);
  }

  @WeddingAccess('settings', 'write')
  @Post(':eventId/menu')
  addOption(
    @ZodParams(eventParamsSchema) params: EventParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(menuOptionInputSchema) body: z.output<typeof menuOptionInputSchema>,
  ): Promise<MenuOptionDto> {
    return this.events.addOption({ context, session }, params.eventId, body);
  }

  @WeddingAccess('settings', 'write')
  @Patch(':eventId/menu/:optionId')
  updateOption(
    @ZodParams(menuParamsSchema) params: MenuParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateMenuOptionSchema) body: z.output<typeof updateMenuOptionSchema>,
  ): Promise<MenuOptionDto> {
    return this.events.updateOption({ context, session }, params.eventId, params.optionId, body);
  }

  @WeddingAccess('settings', 'write')
  @Delete(':eventId/menu/:optionId')
  @HttpCode(204)
  removeOption(
    @ZodParams(menuParamsSchema) params: MenuParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(confirmQuerySchema) query: Confirm,
  ): Promise<void> {
    const { eventId, optionId } = params;
    return this.events.removeOption({ context, session }, eventId, optionId, query.confirm);
  }
}
