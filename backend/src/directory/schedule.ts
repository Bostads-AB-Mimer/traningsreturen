/** After OneCore's Entra → Keycloak attribute sync, which is scheduled at 02:00 UTC. */
const RUN_HOUR_UTC = 3

export function msUntilNextRun(now: Date): number {
  const next = new Date(now)
  next.setUTCHours(RUN_HOUR_UTC, 0, 0, 0)
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1)
  return next.getTime() - now.getTime()
}
