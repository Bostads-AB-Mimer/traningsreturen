import { randomUUID } from 'node:crypto'
import { writeAudit } from '../audit'
import { UserRow } from '../auth/types'
import { db } from '../db/knex'
import { logger } from '../logger'
import { DirectoryConnection, listDirectoryUsers } from './keycloak'
import { planDirectorySync } from './plan'
import { msUntilNextRun } from './schedule'

const ACTOR = 'Keycloak-synk'

/** Creates and updates app users from Keycloak. All changes commit together or not at all. */
export async function syncDirectory(conn: DirectoryConnection): Promise<void> {
  const directory = await listDirectoryUsers(conn)
  const report = await db.transaction(async (trx) => {
    const rows = await trx<UserRow>('users').select('*')
    const plan = planDirectorySync(directory, rows, randomUUID)
    for (const user of plan.creates) {
      await trx('users').insert({ ...user, active: true, is_manager: false })
      await writeAudit(trx, {
        actorUserId: null,
        actorName: ACTOR,
        action: 'user.provisioned',
        entity: 'user',
        entityId: user.id,
        details: {
          username: user.keycloak_username,
          title: user.title,
          department: user.department,
        },
      })
    }
    for (const { id, patch } of plan.updates) {
      await trx('users')
        .where({ id })
        .update({ ...patch, updated_at: trx.fn.now() })
    }
    // After the inserts, so managers created in this run can be referenced.
    for (const { userId, managerId } of plan.managerLinks) {
      await trx('users')
        .where({ id: userId })
        .update({ manager_id: managerId, updated_at: trx.fn.now() })
    }
    for (const id of plan.newManagerIds) {
      await trx('users').where({ id }).update({ is_manager: true, updated_at: trx.fn.now() })
    }
    return {
      keycloakUsers: directory.length,
      employees: plan.employees,
      created: plan.creates.length,
      updated: plan.updates.length,
      managersLinked: plan.managerLinks.length,
      managersMissing: plan.managersMissing,
    }
  })
  logger.info(report, 'directory.sync')
}

/** Syncs at startup and then every night. A failed run is logged and retried the next night. */
export async function startDirectorySync(conn: DirectoryConnection): Promise<void> {
  try {
    await syncDirectory(conn)
  } catch (err) {
    logger.error({ err }, 'directory.sync')
  }
  setTimeout(() => void startDirectorySync(conn), msUntilNextRun(new Date()))
}
