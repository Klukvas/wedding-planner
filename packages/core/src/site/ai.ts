/** Limits of the design helper that are not part of a price plan. */
export const AI_BUDGET = {
  /** $1.5 per wedding over its whole life. */
  ceilingMicroUsd: 1_500_000,
  /** Conservative price of one request, booked before the provider is asked. */
  estimateMicroUsd: { design: 30_000, image: 40_000 },
  /** A reservation this old belongs to a worker that died; it is given back. */
  staleMinutes: 10,
  proposals: { min: 2, max: 3 },
} as const;
