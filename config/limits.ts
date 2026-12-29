/** Product limits and time windows. Prices and plan quotas live in the Plan table (see plans.ts). */
export const LIMITS = {
  /** Months after the wedding when dietary data and guest contacts are purged. */
  retentionMonths: 6,
  retentionNoticeDaysBefore: 14,
  deletionGraceDays: 30,
  /** A wedding stays active (writable) until this many days after its date. */
  archiveAfterDays: 30,
  /** Full plan and published pages survive an unlink or a lapsed studio this long after the date. */
  studioGraceDaysAfterWedding: 30,
  /** Extra days a subscription still counts after its paid period, to absorb webhook delay. */
  subscriptionRenewalGraceDays: 3,
  subscriptionPastDueGraceDays: 7,
  coupleActiveWeddings: 1,

  sessionDays: 30,
  emailVerifyHours: 48,
  passwordResetMinutes: 60,
  teamInviteDays: 14,
  guestSessionDays: 180,
  passwordMinLength: 10,
  passwordMaxLength: 128,

  reminderDaysBeforeDeadline: [14, 3],
  reminderLocalHour: 10,
  notificationLeaseSeconds: 300,
  cronEveryMinutes: 15,

  finderDaysBefore: 1,
  finderDaysAfter: 2,
  timelineShareDaysAfter: 2,
  finderMinQueryLength: 3,
  finderMaxResults: 3,

  planCacheSeconds: 60,
  exportExpiryHours: 24,
  uploadMaxBytes: 10 * 1024 * 1024,
  importMaxRows: 2000,
  maxHouseholdSize: 30,
  maxGuestsPerWedding: 1500,
  maxDayContactsPerWedding: 200,
  maxEventsPerWedding: 12,
  maxTagsPerGuest: 20,
  maxAmountMinor: 2_000_000_000,

  floorGridMinCm: 10,
  floorGridMaxCm: 25,
  undoSteps: 50,
  seatingPollSeconds: 3,

  /**
   * Browser error reports passed on to Sentry per 24 hours, for the whole app. The plan has no
   * per-key limit, so this keeps a stranger from using up the quota that server errors need.
   * The stand and production share that quota; with the stand up 7 days of a month, at most
   * 30 x (32 + 8) = 1,200 of them a month (a window starts with its first report, so 32 windows
   * can touch 31 days).
   */
  browserReportsPerDay: 30,

  /**
   * Server error reports per budget (api, worker, web, cli) per window, kept on local disk so the
   * bound holds while Redis, the database or the API is down. The quota is about 5,000 events a
   * month, shared by production and the stand (assumed up 7 days of a month). A day per
   * environment: 18 x 4 + 6 alerts x 3 (not web) + 30 browser = 120; 32 windows can touch a
   * 31-day month and 8 can touch 7 days: 120 x (32 + 8) = 4,800 at most, 3,840 for production.
   * Repeats of known kinds may use only half, so a new kind still gets through while one floods;
   * a kind is new once unseen for 7 days. Operator alerts have their own allowance.
   */
  serverReports: {
    windowHours: 24,
    perKindEveryMinutes: 60,
    newKindAfterDays: 7,
    kindsRemembered: 200,
    ordinary: { total: 18, repeats: 9, firstPerKind: 2 },
    alerts: { total: 6, repeats: 3, firstPerKind: 1 },
  },
} as const;
