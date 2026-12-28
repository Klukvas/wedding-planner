import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  createDayContactSchema,
  dayContactParamsSchema,
  deleteDayContactQuerySchema,
  refreshVendorPhoneSchema,
  updateDayContactSchema,
  type CreateDayContactInput,
  type DayContactListDto,
  type GuestContactSourceDto,
  type RefreshVendorPhoneInput,
  type UpdateDayContactInput,
  type VendorContactSourceDto,
} from '@wp/core/contracts/day-contacts';
import { timelineParamsSchema } from '@wp/core/contracts/timeline';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, Feature, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { ContactsService } from './contacts.service.js';

type Params = z.output<typeof dayContactParamsSchema>;

@Feature('timeline')
@Controller('weddings/:weddingId/timeline/contacts')
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @WeddingAccess('timeline', 'read')
  @Get()
  list(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<DayContactListDto> {
    return this.contacts.list({ context, session });
  }

  @WeddingAccess('timeline', 'write')
  @Get('sources/guests')
  guests(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<GuestContactSourceDto[]> {
    return this.contacts.guests({ context, session });
  }

  @WeddingAccess('timeline', 'write')
  @Get('sources/vendors')
  vendors(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<VendorContactSourceDto[]> {
    return this.contacts.vendors({ context, session });
  }

  @WeddingAccess('timeline', 'write')
  @Post()
  create(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createDayContactSchema) body: CreateDayContactInput,
  ): Promise<{ id: string }> {
    return this.contacts.create({ context, session }, body);
  }

  @WeddingAccess('timeline', 'write')
  @Patch(':contactId')
  @HttpCode(204)
  update(
    @ZodParams(dayContactParamsSchema) { contactId }: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateDayContactSchema) body: UpdateDayContactInput,
  ): Promise<void> {
    return this.contacts.update({ context, session }, contactId, body);
  }

  @WeddingAccess('timeline', 'write')
  @Post(':contactId/refresh-vendor-phone')
  @HttpCode(204)
  refresh(
    @ZodParams(dayContactParamsSchema) { contactId }: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(refreshVendorPhoneSchema) body: RefreshVendorPhoneInput,
  ): Promise<void> {
    return this.contacts.refresh({ context, session }, contactId, body);
  }

  @WeddingAccess('timeline', 'write')
  @Delete(':contactId')
  @HttpCode(204)
  remove(
    @ZodParams(dayContactParamsSchema) { contactId }: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(deleteDayContactQuerySchema)
    { version, confirmActiveShare }: z.output<typeof deleteDayContactQuerySchema>,
  ): Promise<void> {
    return this.contacts.remove({ context, session }, contactId, version, confirmActiveShare);
  }
}
