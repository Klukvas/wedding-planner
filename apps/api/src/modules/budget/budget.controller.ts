import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  budgetParamsSchema,
  categoryParamsSchema,
  CONTRACT_MAX_BYTES,
  createCategorySchema,
  createItemSchema,
  createPaymentSchema,
  createVendorSchema,
  itemParamsSchema,
  paymentParamsSchema,
  updateCategorySchema,
  updateItemSchema,
  updatePaymentSchema,
  updateVendorSchema,
  vendorParamsSchema,
  type BudgetDto,
  type ContractDto,
  type CreatedDto,
} from '@wp/core/contracts/budget';
import { AppError } from '@wp/core/errors';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, Feature, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { boundedUpload } from '../../common/bounded-upload.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { BudgetService } from './budget.service.js';
import { ContractsService } from './contracts.service.js';

// One byte over the limit, so that a file of exactly the limit is accepted.
const upload = boundedUpload('file', {
  limits: { fileSize: CONTRACT_MAX_BYTES + 1, files: 1, fields: 0 },
  defParamCharset: 'utf8',
});

@Feature('budget')
@Controller('weddings/:weddingId/budget')
export class BudgetController {
  constructor(
    private readonly budget: BudgetService,
    private readonly contracts: ContractsService,
    private readonly limiter: RateLimiter,
  ) {}

  @WeddingAccess('budget', 'read')
  @Get()
  get(
    @ZodParams(budgetParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<BudgetDto> {
    return this.budget.get({ context, session });
  }

  @WeddingAccess('budget', 'write')
  @Post('categories')
  createCategory(
    @ZodParams(budgetParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createCategorySchema) body: z.output<typeof createCategorySchema>,
  ): Promise<CreatedDto> {
    return this.budget.createCategory({ context, session }, body);
  }

  @WeddingAccess('budget', 'write')
  @Patch('categories/:categoryId')
  @HttpCode(204)
  updateCategory(
    @ZodParams(categoryParamsSchema) params: z.output<typeof categoryParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateCategorySchema) body: z.output<typeof updateCategorySchema>,
  ): Promise<void> {
    return this.budget.updateCategory({ context, session }, params.categoryId, body);
  }

  @WeddingAccess('budget', 'write')
  @Delete('categories/:categoryId')
  @HttpCode(204)
  removeCategory(
    @ZodParams(categoryParamsSchema) params: z.output<typeof categoryParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.budget.removeCategory({ context, session }, params.categoryId);
  }

  @WeddingAccess('budget', 'write')
  @Post('items')
  createItem(
    @ZodParams(budgetParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createItemSchema) body: z.output<typeof createItemSchema>,
  ): Promise<CreatedDto> {
    return this.budget.createItem({ context, session }, body);
  }

  @WeddingAccess('budget', 'write')
  @Patch('items/:itemId')
  @HttpCode(204)
  updateItem(
    @ZodParams(itemParamsSchema) params: z.output<typeof itemParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateItemSchema) body: z.output<typeof updateItemSchema>,
  ): Promise<void> {
    return this.budget.updateItem({ context, session }, params.itemId, body);
  }

  @WeddingAccess('budget', 'write')
  @Delete('items/:itemId')
  @HttpCode(204)
  removeItem(
    @ZodParams(itemParamsSchema) params: z.output<typeof itemParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.budget.removeItem({ context, session }, params.itemId);
  }

  @WeddingAccess('budget', 'write')
  @Post('vendors')
  createVendor(
    @ZodParams(budgetParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createVendorSchema) body: z.output<typeof createVendorSchema>,
  ): Promise<CreatedDto> {
    return this.budget.createVendor({ context, session }, body);
  }

  @WeddingAccess('budget', 'write')
  @Patch('vendors/:vendorId')
  @HttpCode(204)
  updateVendor(
    @ZodParams(vendorParamsSchema) params: z.output<typeof vendorParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateVendorSchema) body: z.output<typeof updateVendorSchema>,
  ): Promise<void> {
    return this.budget.updateVendor({ context, session }, params.vendorId, body);
  }

  @WeddingAccess('budget', 'write')
  @Delete('vendors/:vendorId')
  @HttpCode(204)
  removeVendor(
    @ZodParams(vendorParamsSchema) params: z.output<typeof vendorParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.budget.removeVendor({ context, session }, params.vendorId);
  }

  /** Multipart with the file in "file". */
  @WeddingAccess('budget', 'write')
  @Put('vendors/:vendorId/contract')
  @UseInterceptors(upload)
  async setContract(
    @ZodParams(vendorParamsSchema) params: z.output<typeof vendorParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
  ): Promise<ContractDto> {
    await this.limiter.attempt([
      { key: `contract:${session.user.id}`, windowSeconds: 3600, maxAttempts: 60 },
    ]);
    if (!file) throw new AppError('validation_failed', 'A file is required');
    if (file.buffer.length > CONTRACT_MAX_BYTES) throw new AppError('payload_too_large');
    return this.contracts.replace({ context, session }, params.vendorId, {
      data: file.buffer,
      name: file.originalname,
    });
  }

  @WeddingAccess('budget', 'read')
  @Get('vendors/:vendorId/contract')
  async contract(
    @ZodParams(vendorParamsSchema) params: z.output<typeof vendorParamsSchema>,
    @CurrentWedding() context: WeddingContext,
  ): Promise<StreamableFile> {
    const file = await this.contracts.download(context.wedding.id, params.vendorId);
    const ascii = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    return new StreamableFile(file.data, {
      type: file.type,
      disposition: `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      length: file.data.length,
    });
  }

  @WeddingAccess('budget', 'write')
  @Delete('vendors/:vendorId/contract')
  @HttpCode(204)
  removeContract(
    @ZodParams(vendorParamsSchema) params: z.output<typeof vendorParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.contracts.remove({ context, session }, params.vendorId);
  }

  @WeddingAccess('budget', 'write')
  @Post('payments')
  createPayment(
    @ZodParams(budgetParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createPaymentSchema) body: z.output<typeof createPaymentSchema>,
  ): Promise<CreatedDto> {
    return this.budget.createPayment({ context, session }, body);
  }

  @WeddingAccess('budget', 'write')
  @Patch('payments/:paymentId')
  @HttpCode(204)
  updatePayment(
    @ZodParams(paymentParamsSchema) params: z.output<typeof paymentParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updatePaymentSchema) body: z.output<typeof updatePaymentSchema>,
  ): Promise<void> {
    return this.budget.updatePayment({ context, session }, params.paymentId, body);
  }

  @WeddingAccess('budget', 'write')
  @Delete('payments/:paymentId')
  @HttpCode(204)
  removePayment(
    @ZodParams(paymentParamsSchema) params: z.output<typeof paymentParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.budget.removePayment({ context, session }, params.paymentId);
  }
}
