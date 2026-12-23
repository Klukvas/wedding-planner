import { Controller, Get } from '@nestjs/common';
import type { ReminderBoardDto } from '@wp/core/contracts/reminders';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodParams } from '../../common/zod.js';
import { RemindersService } from './reminders.service.js';

@Controller('weddings/:weddingId/reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @WeddingAccess('invitation', 'read')
  @Get()
  board(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<ReminderBoardDto> {
    return this.reminders.board({ context, session });
  }
}
