import type { Locale } from '@wp/config/locales';
import { getMessages } from 'next-intl/server';
import type eventsDictionary from '../../../../messages/uk/events.json';
import type timelineDictionary from '../../../../messages/uk/timeline.json';

export async function timelineMessages(locale: Locale) {
  const { timeline, events } = (await getMessages({ locale })) as {
    timeline: typeof timelineDictionary;
    events: typeof eventsDictionary;
  };
  const { schedule, zone, nextDay, duration, contacts } = timeline;
  return {
    timeline: {
      public: timeline.public,
      schedule,
      zone,
      nextDay,
      duration,
      contacts: { title: contacts.title, roles: contacts.roles, arrives: contacts.arrives },
    },
    events: { kind: events.kind },
  };
}

export interface ShareSettings {
  messages: Record<Locale, Awaited<ReturnType<typeof timelineMessages>>>;
  brandName: string;
}
