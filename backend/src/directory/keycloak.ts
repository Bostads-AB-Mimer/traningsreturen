/** The parts of a Keycloak user (admin REST API) that the sync reads. */
export interface DirectoryUser {
  id: string
  username: string
  firstName?: string | null
  lastName?: string | null
  enabled?: boolean
  attributes?: Record<string, string[]> | null
}

export interface DirectoryConnection {
  /** Realm URL reachable from the backend, e.g. https://auth.mimer.nu/realms/onecore. */
  realmUrl: string
  /** Confidential client whose service account has the `view-users` role. */
  clientId: string
  clientSecret: string
}

const PAGE_SIZE = 100
const TIMEOUT_MS = 30_000

async function fetchToken(conn: DirectoryConnection): Promise<string> {
  const res = await fetch(`${conn.realmUrl}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: conn.clientId,
      client_secret: conn.clientSecret,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`Keycloak token request failed: ${res.status}`)
  return ((await res.json()) as { access_token: string }).access_token
}

/** Lists every user in the realm. Throws rather than returning a partial list. */
export async function listDirectoryUsers(conn: DirectoryConnection): Promise<DirectoryUser[]> {
  const token = await fetchToken(conn)
  const usersUrl = `${conn.realmUrl.replace('/realms/', '/admin/realms/')}/users`
  const all: DirectoryUser[] = []
  for (let first = 0; ; first += PAGE_SIZE) {
    const query = new URLSearchParams({
      first: String(first),
      max: String(PAGE_SIZE),
      // The default representation leaves out the attributes.
      briefRepresentation: 'false',
    })
    const res = await fetch(`${usersUrl}?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`Keycloak user list failed: ${res.status}`)
    const page = (await res.json()) as DirectoryUser[]
    all.push(...page)
    if (page.length < PAGE_SIZE) return all
  }
}
