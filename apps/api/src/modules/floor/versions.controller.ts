import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import {
  floorParamsSchema,
  saveVersionSchema,
  versionParamsSchema,
  type RestoreResultDto,
  type VersionDto,
  type VersionPreviewDto,
} from '@wp/core/contracts/floor';
import type { z } from 'zod';
import { CurrentSession, Feature, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext } from '../../access/types.js';
import { BulkWrite } from '../../common/bulk-write.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { VersionsService } from './versions.service.js';

type FloorParams = z.output<typeof floorParamsSchema>;
type VersionParams = z.output<typeof versionParamsSchema>;

@Feature('planVersions')
@Controller('weddings/:weddingId/events/:eventId/floor/versions')
export class VersionsController {
  constructor(private readonly versions: VersionsService) {}

  @WeddingAccess('seating', 'read')
  @Get()
  async list(@ZodParams(floorParamsSchema) ref: FloorParams): Promise<{ versions: VersionDto[] }> {
    return { versions: await this.versions.list(ref) };
  }

  @WeddingAccess('seating', 'write')
  @BulkWrite()
  @Post()
  save(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
    @ZodBody(saveVersionSchema) body: z.output<typeof saveVersionSchema>,
  ): Promise<VersionDto> {
    return this.versions.save(ref, session.user, body.name);
  }

  @WeddingAccess('seating', 'read')
  @Get(':versionId')
  preview(
    @ZodParams(versionParamsSchema) { versionId, ...ref }: VersionParams,
  ): Promise<VersionPreviewDto> {
    return this.versions.preview(ref, versionId);
  }

  @WeddingAccess('seating', 'write')
  @HttpCode(204)
  @Delete(':versionId')
  remove(
    @ZodParams(versionParamsSchema) { versionId, ...ref }: VersionParams,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.versions.remove(ref, session.user, versionId);
  }

  @WeddingAccess('seating', 'write')
  @HttpCode(200)
  @BulkWrite()
  @Post(':versionId/restore')
  restore(
    @ZodParams(versionParamsSchema) { versionId, ...ref }: VersionParams,
    @CurrentSession() session: SessionContext,
  ): Promise<RestoreResultDto> {
    return this.versions.restore(ref, session.user, versionId);
  }
}
