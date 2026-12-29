import { UserRow } from '../auth/types'
import { DirectoryUser } from './keycloak'

type ProfilePatch = Partial<
  Pick<UserRow, 'keycloak_username' | 'keycloak_id' | 'name' | 'title' | 'department'>
>

export interface NewUser {
  id: string
  keycloak_username: string
  keycloak_id: string
  name: string
  department: string
  title: string
}

export interface DirectorySyncPlan {
  employees: number
  creates: NewUser[]
  updates: { id: string; patch: ProfilePatch }[]
  managerLinks: { userId: string; managerId: string }[]
  /** Users to flag as managers, so they show up as delegation options. */
  newManagerIds: string[]
  /** Employees whose manager has no app account (not an employee in Keycloak). */
  managersMissing: number
}

function attribute(user: DirectoryUser, name: string): string {
  return user.attributes?.[name]?.[0]?.trim() ?? ''
}

/** Mimer's employees are the enabled accounts whose employeeId starts with "YY". */
export function isEmployee(user: DirectoryUser): boolean {
  return user.enabled !== false && /^yy/i.test(attribute(user, 'employeeId'))
}

/**
 * Works out what to change in the app's users to match the directory. Like the
 * login sync, empty directory values never overwrite existing data. Accounts
 * are never deactivated or reactivated here; that stays an admin decision.
 */
export function planDirectorySync(
  directory: DirectoryUser[],
  rows: UserRow[],
  newId: () => string,
): DirectorySyncPlan {
  const employees = directory.filter(isEmployee)
  const rowById = new Map(rows.map((r) => [r.id, r]))
  const rowByKeycloakId = new Map(rows.filter((r) => r.keycloak_id).map((r) => [r.keycloak_id, r]))
  const rowByUsername = new Map(
    rows.filter((r) => r.keycloak_username).map((r) => [r.keycloak_username!.toLowerCase(), r]),
  )
  const plan: DirectorySyncPlan = {
    employees: employees.length,
    creates: [],
    updates: [],
    managerLinks: [],
    newManagerIds: [],
    managersMissing: 0,
  }

  const appIdByKeycloakId = new Map<string, string>()
  for (const row of rows) {
    if (row.keycloak_id) appIdByKeycloakId.set(row.keycloak_id, survivingId(row, rowById))
  }

  for (const user of employees) {
    const profile = {
      name: [user.firstName?.trim(), user.lastName?.trim()].filter(Boolean).join(' '),
      title: attribute(user, 'jobTitle'),
      department: attribute(user, 'officeLocation'),
    }
    const username = user.username.toLowerCase()
    const row = rowByKeycloakId.get(user.id) ?? rowByUsername.get(username)
    if (!row) {
      const id = newId()
      plan.creates.push({
        id,
        keycloak_username: user.username,
        keycloak_id: user.id,
        ...profile,
        name: profile.name || user.username,
      })
      appIdByKeycloakId.set(user.id, id)
      continue
    }
    appIdByKeycloakId.set(user.id, survivingId(row, rowById))
    if (row.merged_into_user_id) continue

    const patch: ProfilePatch = {}
    if (row.keycloak_id !== user.id) patch.keycloak_id = user.id
    if (row.keycloak_username?.toLowerCase() !== username && !rowByUsername.has(username)) {
      patch.keycloak_username = user.username
    }
    for (const field of ['name', 'title', 'department'] as const) {
      if (profile[field] && profile[field] !== row[field]) patch[field] = profile[field]
    }
    if (Object.keys(patch).length) plan.updates.push({ id: row.id, patch })
  }

  const managerIds = new Set<string>()
  for (const user of employees) {
    const managerKeycloakId = attribute(user, 'managerId')
    if (!managerKeycloakId || managerKeycloakId === user.id) continue
    const userId = appIdByKeycloakId.get(user.id)!
    const managerId = appIdByKeycloakId.get(managerKeycloakId)
    if (!managerId) {
      plan.managersMissing += 1
      continue
    }
    if (managerId === userId) continue
    managerIds.add(managerId)
    if (rowById.get(userId)?.manager_id !== managerId) plan.managerLinks.push({ userId, managerId })
  }
  plan.newManagerIds = [...managerIds].filter((id) => !rowById.get(id)?.is_manager)
  return plan
}

/** Follows account merges to the account that is still in use. */
function survivingId(row: UserRow, rowById: Map<string, UserRow>): string {
  const seen = new Set<string>()
  let current = row
  while (current.merged_into_user_id && !seen.has(current.id)) {
    seen.add(current.id)
    const next = rowById.get(current.merged_into_user_id)
    if (!next) break
    current = next
  }
  return current.id
}
