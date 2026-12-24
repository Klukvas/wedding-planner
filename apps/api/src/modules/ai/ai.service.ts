import { createHash } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  designResultSchema,
  type AiGenerationDto,
  type AiSlot,
  type AiStateDto,
  type DesignRequest,
  type ImageGenerationRequest,
} from '@wp/core/contracts/ai';
import type { TemplateKey } from '@wp/core/contracts/site';
import { AppError } from '@wp/core/errors';
import { AI_BUDGET } from '@wp/core/site/ai';
import { containsLink } from '@wp/core/site/moderation';
import { TEMPLATE_THEMES } from '@wp/core/site/templates';
import { Prisma, type AiGeneration, type AiKind, type Db, type DbClient } from '@wp/db';
import { z } from 'zod';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import type { Logger } from '../../common/logger.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { JobRegistry } from '../../infra/job-registry.js';
import { Plans } from '../../infra/plans.js';
import { Queues } from '../../infra/queues.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { IMAGE, type ImageProvider } from '../../providers/image/image.js';
import { FakeLlm } from '../../providers/llm/fake.js';
import { LLM, type LlmProvider } from '../../providers/llm/llm.js';
import { SiteMedia } from '../site/media.service.js';
import { cabinetMediaBase } from '../site/site.service.js';
import { DESIGN_TASK, designOutputSchema, designPrompt, refineProposals } from './design.js';
import { fakeDesign } from './fake-design.js';

export interface AiCaller {
  context: WeddingContext;
  session: SessionContext;
}

const newestFirst = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.AiGenerationOrderByWithRelationInput[];

const inputSchema = z.object({
  text: z.string(),
  templateKey: z.string(),
  locale: z.enum(['uk', 'pl', 'en']).optional(),
  slot: z.enum(['vignette', 'background', 'monogram', 'hero']).optional(),
});
type Input = z.infer<typeof inputSchema>;

/** The picture generator gets a fixed frame around the couple's idea; never any lettering. */
const PICTURE: Record<AiSlot, { width: number; height: number; frame: (idea: string) => string }> =
  {
    vignette: {
      width: 1024,
      height: 640,
      frame: (idea) =>
        `Delicate watercolour vignette of ${idea}, centred, soft washes, pure white background, no text, no letters, no people`,
    },
    background: {
      width: 1024,
      height: 1536,
      frame: (idea) =>
        `Very pale watercolour paper background inspired by ${idea}, faint washes along the edges, empty centre, no text, no letters, no people`,
    },
    monogram: {
      width: 800,
      height: 800,
      frame: (idea) =>
        `Fine ornamental monogram wreath inspired by ${idea}, empty centre, thin botanical line and watercolour, pure white background, no text, no letters`,
    },
    hero: {
      width: 1200,
      height: 1500,
      frame: (idea) =>
        `Atmospheric editorial picture inspired by ${idea}, natural light, film colours, no text, no letters, no faces`,
    },
  };

const rejectLinks = (path: string, text: string) => {
  if (containsLink(text)) {
    throw new AppError('validation_failed', 'Request validation failed', [
      { path, message: 'links_not_allowed' },
    ]);
  }
};

@Injectable()
export class AiService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LLM) private readonly llm: LlmProvider,
    @Inject(IMAGE) private readonly image: ImageProvider,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly plans: Plans,
    private readonly queues: Queues,
    private readonly jobs: JobRegistry,
    private readonly cron: CronRegistry,
    private readonly media: SiteMedia,
  ) {}

  onModuleInit(): void {
    if (this.llm instanceof FakeLlm) this.llm.register(DESIGN_TASK, fakeDesign);
    this.jobs.register('ai', 'generate', (data) =>
      this.run(z.object({ generationId: z.string() }).parse(data).generationId),
    );
    this.cron.register('ai-reservations', (now) => this.releaseStale(now));
  }

  /** A reservation whose worker never finished must not keep the couple's allowance. */
  async releaseStale(now: Date, weddingId?: string, client: DbClient = this.db): Promise<void> {
    await client.aiGeneration.updateMany({
      where: {
        weddingId,
        status: 'reserved',
        createdAt: { lt: new Date(now.getTime() - AI_BUDGET.staleMinutes * 60_000) },
      },
      data: { status: 'failed', errorCode: 'timeout', finishedAt: now },
    });
  }

  private async spent(weddingId: string, client: DbClient): Promise<number> {
    const sum = await client.aiGeneration.aggregate({
      where: { weddingId },
      _sum: { costMicroUsd: true },
    });
    return sum._sum.costMicroUsd ?? 0;
  }

  private used(weddingId: string, client: DbClient): Promise<number> {
    return client.aiGeneration.count({
      where: { weddingId, status: { in: ['reserved', 'done'] } },
    });
  }

  private async present(row: AiGeneration, cached = false): Promise<AiGenerationDto> {
    const input = inputSchema.parse(row.input);
    const output = (row.output ?? {}) as { stage?: AiGenerationDto['stage']; proposals?: unknown };
    const proposals = designResultSchema.shape.proposals.safeParse(output.proposals);
    const file =
      row.kind === 'image' && row.status === 'done' && row.fileId
        ? await this.db.storedFile.findUnique({ where: { id: row.fileId } })
        : null;
    return {
      id: row.id,
      kind: row.kind,
      status: row.status === 'reserved' ? 'running' : row.status,
      stage: row.status === 'reserved' ? (output.stage ?? 'waiting') : 'finishing',
      createdAt: row.createdAt.toISOString(),
      cached,
      request: {
        text: input.text,
        templateKey: input.templateKey as TemplateKey,
        locale: input.locale,
        slot: input.slot,
      },
      proposals: proposals.success ? proposals.data : undefined,
      image: file ? this.media.describe(file, cabinetMediaBase(row.weddingId)) : undefined,
    };
  }

  async state({ context }: AiCaller): Promise<AiStateDto> {
    const weddingId = context.wedding.id;
    await this.releaseStale(new Date(), weddingId);
    const [plan, used, spent, kept, ...failures] = await Promise.all([
      this.plans.forWedding(weddingId),
      this.used(weddingId, this.db),
      this.spent(weddingId, this.db),
      this.db.aiGeneration.findMany({
        where: { weddingId, status: { in: ['reserved', 'done'] } },
        orderBy: newestFirst,
        take: 8,
      }),
      // The last failure of each kind, so the page can say that an attempt came to nothing.
      ...(['design', 'image'] as const).map((kind) =>
        this.db.aiGeneration.findFirst({
          where: { weddingId, kind, status: 'failed' },
          orderBy: newestFirst,
        }),
      ),
    ]);
    const readable = failures.filter(
      (row) => row !== null && inputSchema.safeParse(row.input).success,
    );
    const recent = [...kept, ...(readable as AiGeneration[])].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
    );
    const limit = plan.limits.aiGenerations;
    return {
      quota: { limit, used, remaining: limit === null ? null : Math.max(0, limit - used) },
      budgetExhausted: spent >= AI_BUDGET.ceilingMicroUsd,
      stub: { texts: this.llm.name === 'fake', images: this.image.name === 'fake' },
      generations: await Promise.all(recent.map((row) => this.present(row))),
    };
  }

  async get({ context }: AiCaller, generationId: string): Promise<AiGenerationDto> {
    const row = await this.db.aiGeneration.findFirst({
      where: { id: generationId, weddingId: context.wedding.id },
    });
    if (!row) throw new AppError('not_found');
    return this.present(row);
  }

  async design(caller: AiCaller, request: DesignRequest): Promise<AiGenerationDto> {
    rejectLinks('mood', request.mood);
    return this.reserve(caller, 'design', {
      text: request.mood,
      templateKey: request.templateKey,
      locale: request.locale,
    });
  }

  async picture(caller: AiCaller, request: ImageGenerationRequest): Promise<AiGenerationDto> {
    rejectLinks('idea', request.idea);
    if (!(TEMPLATE_THEMES[request.templateKey].slots as readonly string[]).includes(request.slot)) {
      throw new AppError('validation_failed', 'Request validation failed', [
        { path: 'slot', message: 'unsupported_slot' },
      ]);
    }
    return this.reserve(caller, 'image', {
      text: request.idea,
      templateKey: request.templateKey,
      slot: request.slot,
    });
  }

  /**
   * Cache, quota and money are decided under the wedding lock, so parallel requests cannot
   * overshoot. A finished or running generation for the same request costs nothing.
   */
  private async reserve(caller: AiCaller, kind: AiKind, input: Input): Promise<AiGenerationDto> {
    const weddingId = caller.context.wedding.id;
    const provider = kind === 'design' ? this.llm.name : this.image.name;
    const normalized = input.text.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
    const inputHash = createHash('sha256')
      .update(
        JSON.stringify([kind, normalized, input.templateKey, input.locale, input.slot, provider]),
      )
      .digest('hex');
    const cost = provider === 'fake' ? 0 : AI_BUDGET.estimateMicroUsd[kind];

    const reserved = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      await this.releaseStale(new Date(), weddingId, tx);
      const earlier = await tx.aiGeneration.findFirst({
        where: {
          weddingId,
          inputHash,
          OR: [
            { status: 'reserved' },
            { status: 'done', ...(kind === 'image' ? { fileId: { not: null } } : {}) },
          ],
        },
        orderBy: { createdAt: 'desc' },
      });
      if (earlier) return { row: earlier, cached: true };

      const plan = await this.plans.forWedding(weddingId, tx);
      this.plans.assertWithinLimit(
        plan.limits.aiGenerations,
        await this.used(weddingId, tx),
        'aiGenerations',
      );
      if ((await this.spent(weddingId, tx)) + Math.max(cost, 1) > AI_BUDGET.ceilingMicroUsd) {
        throw new AppError('limit_reached', 'The budget of this wedding is used up', {
          name: 'aiBudget',
        });
      }
      const row = await tx.aiGeneration.create({
        data: {
          weddingId,
          userId: caller.session.user.id,
          kind,
          inputHash,
          input,
          output: { stage: 'waiting' },
          provider,
          costMicroUsd: cost,
        },
      });
      return { row, cached: false };
    });

    if (!reserved.cached) {
      try {
        // No automatic retry: a failed request is given back and the couple decides.
        await this.queues.add('ai', 'generate', { generationId: reserved.row.id }, { attempts: 1 });
      } catch (error) {
        await this.fail(reserved.row.id, 'unavailable');
        throw error;
      }
    }
    return this.present(reserved.row, reserved.cached);
  }

  private async fail(id: string, errorCode: string): Promise<void> {
    await this.db.aiGeneration.updateMany({
      where: { id, status: 'reserved' },
      data: { status: 'failed', errorCode, finishedAt: new Date(), output: Prisma.DbNull },
    });
  }

  private async stage(id: string, stage: AiGenerationDto['stage']): Promise<void> {
    await this.db.aiGeneration.updateMany({
      where: { id, status: 'reserved' },
      data: { output: { stage } },
    });
  }

  /** The job itself. Errors are recorded on the row, which also returns the allowance. */
  async run(generationId: string): Promise<void> {
    const row = await this.db.aiGeneration.findFirst({
      where: { id: generationId, status: 'reserved' },
    });
    if (!row) return;
    try {
      const input = inputSchema.parse(row.input);
      if (row.kind === 'design') await this.writeDesign(row, input);
      else await this.paint(row, input);
    } catch (error) {
      // The request text is personal; only the error itself is logged.
      this.logger.error({ err: error, id: row.id, kind: row.kind }, 'Generation failed');
      await this.fail(row.id, error instanceof AppError ? error.code : 'provider_error');
    }
  }

  private async writeDesign(row: AiGeneration, input: Input): Promise<void> {
    await this.stage(row.id, 'writing');
    const templateKey = input.templateKey as TemplateKey;
    const { system, prompt } = designPrompt({
      mood: input.text,
      locale: input.locale ?? 'uk',
      templateKey,
    });
    const result = await this.llm.generate({
      task: DESIGN_TASK,
      system,
      prompt,
      schema: designOutputSchema,
      maxTokens: 4_000,
    });
    await this.db.aiGeneration.updateMany({
      where: { id: row.id, status: 'reserved' },
      data: {
        status: 'done',
        model: result.model,
        output: { proposals: refineProposals(templateKey, result.data) },
        finishedAt: new Date(),
      },
    });
  }

  private async paint(row: AiGeneration, input: Input): Promise<void> {
    await this.stage(row.id, 'painting');
    const spec = PICTURE[input.slot ?? 'vignette'];
    const idea = input.text.replace(/["'`<>{}\n\r]+/g, ' ').trim();
    const picture = await this.image.generate({
      prompt: spec.frame(idea),
      width: spec.width,
      height: spec.height,
    });
    await this.stage(row.id, 'finishing');
    const file = await this.media.store(row.weddingId, 'ai_image', picture.data, {
      userId: row.userId ?? undefined,
    });
    await this.db.aiGeneration.updateMany({
      where: { id: row.id, status: 'reserved' },
      data: { status: 'done', fileId: file.id, output: {}, finishedAt: new Date() },
    });
  }
}
