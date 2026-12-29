import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  bulkMarkSentSchema,
  deliveryHistoryQuerySchema,
  sendBoardQuerySchema,
  sendEmailSchema,
  type BulkMarkResultDto,
  type DeliveryHistoryDto,
  type SendBoardDto,
  type SendEmailResultDto,
} from '@wp/core/contracts/delivery';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { BulkWrite, ORDINARY } from '../../common/bulk-write.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { DeliveryService } from './delivery.service.js';

@Controller('weddings/:weddingId/delivery')
export class DeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  @WeddingAccess('invitation', 'read')
  @Get()
  board(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(sendBoardQuerySchema) query: z.output<typeof sendBoardQuerySchema>,
  ): Promise<SendBoardDto> {
    return this.delivery.board({ context, session }, query);
  }

  @WeddingAccess('invitation', 'read')
  @Get('history')
  history(
    @CurrentWedding() { wedding }: WeddingContext,
    @ZodQuery(deliveryHistoryQuerySchema) query: z.output<typeof deliveryHistoryQuerySchema>,
  ): Promise<DeliveryHistoryDto> {
    return this.delivery.history(wedding.id, query);
  }

  @WeddingAccess('invitation', 'write')
  @BulkWrite({ list: 'householdIds', over: ORDINARY.rows })
  @Post('mark-sent')
  @HttpCode(200)
  markSent(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(bulkMarkSentSchema) body: z.output<typeof bulkMarkSentSchema>,
  ): Promise<BulkMarkResultDto> {
    return this.delivery.markSent({ context, session }, body);
  }

  /** Mails the guests' addresses, so it also needs access to guest data. */
  @WeddingAccess('invitation', 'write')
  @BulkWrite({ list: 'householdIds', over: ORDINARY.rows })
  @Post('email')
  @HttpCode(200)
  email(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(sendEmailSchema) body: z.output<typeof sendEmailSchema>,
  ): Promise<SendEmailResultDto> {
    if (!can(context.facts, 'guests', 'read')) throw new AppError('forbidden');
    return this.delivery.sendEmails({ context, session }, body);
  }
}
