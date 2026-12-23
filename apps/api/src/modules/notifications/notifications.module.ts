import { Module } from '@nestjs/common';
import { DigestService } from './digest.service.js';
import { PaymentNoticeService } from './payments.service.js';
import { PreferencesController } from './preferences.controller.js';
import { PreferencesService } from './preferences.service.js';
import { TeamMail } from './team-mail.js';
import { UnsubscribeController } from './unsubscribe.controller.js';
import { UnsubscribeService } from './unsubscribe.service.js';

@Module({
  controllers: [PreferencesController, UnsubscribeController],
  providers: [
    DigestService,
    PaymentNoticeService,
    PreferencesService,
    TeamMail,
    UnsubscribeService,
  ],
  exports: [TeamMail],
})
export class NotificationsModule {}
