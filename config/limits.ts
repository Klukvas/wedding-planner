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
   * The stand and production share that quota: together at most about 1,900 a month.
   */
  browserReportsPerDay: 30,
} as const;
