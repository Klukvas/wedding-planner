import { Module } from '@nestjs/common';
import { StudiosModule } from '../studios/studios.module.js';
import { DeletionService } from './deletion.service.js';
import { DietExports } from './diet-exports.js';
import { DeletionJournal } from './journal.js';
import { PrivacyMail } from './privacy-mail.js';
import { PrivacyController } from './privacy.controller.js';
import { PrivacyService } from './privacy.service.js';
import { Replay } from './replay.js';
import { Retention } from './retention.js';

@Module({
  imports: [StudiosModule],
  controllers: [PrivacyController],
  providers: [
    DeletionService,
    DeletionJournal,
    DietExports,
    PrivacyMail,
    PrivacyService,
    Replay,
    Retention,
  ],
  exports: [DeletionService, DeletionJournal, Replay, Retention],
})
export class PrivacyModule {}
