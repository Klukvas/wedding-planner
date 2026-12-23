import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  aiParamsSchema,
  designRequestSchema,
  imageRequestSchema,
  type AiGenerationDto,
  type AiStateDto,
} from '@wp/core/contracts/ai';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, Feature, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { AiService } from './ai.service.js';

@Feature('aiAssistant')
@Controller('weddings/:weddingId/ai')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly limiter: RateLimiter,
  ) {}

  private async throttle(session: SessionContext): Promise<void> {
    await this.limiter.attempt([
      { key: `ai:${session.user.id}`, windowSeconds: 3600, maxAttempts: 40 },
    ]);
  }

  @WeddingAccess('invitation', 'read')
  @Get()
  state(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<AiStateDto> {
    return this.ai.state({ context, session });
  }

  @WeddingAccess('invitation', 'read')
  @Get('generations/:generationId')
  generation(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodParams(aiParamsSchema) params: z.output<typeof aiParamsSchema>,
  ): Promise<AiGenerationDto> {
    return this.ai.get({ context, session }, params.generationId);
  }

  @WeddingAccess('invitation', 'write')
  @Post('design')
  @HttpCode(200)
  async design(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(designRequestSchema) body: z.output<typeof designRequestSchema>,
  ): Promise<AiGenerationDto> {
    await this.throttle(session);
    return this.ai.design({ context, session }, body);
  }

  @WeddingAccess('invitation', 'write')
  @Post('image')
  @HttpCode(200)
  async image(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(imageRequestSchema) body: z.output<typeof imageRequestSchema>,
  ): Promise<AiGenerationDto> {
    await this.throttle(session);
    return this.ai.picture({ context, session }, body);
  }
}
