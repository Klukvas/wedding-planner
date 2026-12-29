import { AiModule } from './ai/ai.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BillingModule } from './billing/billing.module.js';
import { BudgetModule } from './budget/budget.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { EventsModule } from './events/events.module.js';
import { FinderModule } from './finder/finder.module.js';
import { FloorModule } from './floor/floor.module.js';
import { GuestsModule } from './guests/guests.module.js';
import { HallsModule } from './halls/halls.module.js';
import { HealthModule } from './health/health.module.js';
import { InvitesModule } from './invites/invites.module.js';
import { MonitoringModule } from './monitoring/monitoring.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PrintModule } from './print/print.module.js';
import { PrivacyModule } from './privacy/privacy.module.js';
import { RemindersModule } from './reminders/reminders.module.js';
import { RsvpModule } from './rsvp/rsvp.module.js';
import { SeatingModule } from './seating/seating.module.js';
import { SiteModule } from './site/site.module.js';
import { StudiosModule } from './studios/studios.module.js';
import { TeamModule } from './team/team.module.js';
import { TimelineModule } from './timeline/timeline.module.js';
import { WeddingsModule } from './weddings/weddings.module.js';

/** Loaded by both the HTTP server and the worker, so processors and scans are registered. */
export const FEATURE_MODULES = [
  AiModule,
  AuthModule,
  BillingModule,
  BudgetModule,
  DeliveryModule,
  EventsModule,
  FinderModule,
  FloorModule,
  GuestsModule,
  HallsModule,
  HealthModule,
  InvitesModule,
  MonitoringModule,
  NotificationsModule,
  PrintModule,
  PrivacyModule,
  RemindersModule,
  RsvpModule,
  SeatingModule,
  SiteModule,
  StudiosModule,
  TeamModule,
  TimelineModule,
  WeddingsModule,
];
