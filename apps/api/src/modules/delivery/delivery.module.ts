import { Module } from '@nestjs/common';
import { InvitesModule } from '../invites/invites.module.js';
import { DeliveryController } from './delivery.controller.js';
import { DeliveryService } from './delivery.service.js';
import { EmailDelivery } from './email-delivery.js';

@Module({
  imports: [InvitesModule],
  controllers: [DeliveryController],
  providers: [DeliveryService, EmailDelivery],
})
export class DeliveryModule {}
