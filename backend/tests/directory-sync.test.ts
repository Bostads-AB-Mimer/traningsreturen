import { createServer, Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { UserRow } from '../src/auth/types'
import { DirectoryUser, listDirectoryUsers } from '../src/directory/keycloak'
import { isEmployee, planDirectorySync } from '../src/directory/plan'
import { msUntilNextRun } from '../src/directory/schedule'

function person(id: string, extra: Partial<DirectoryUser> = {}): DirectoryUser {
  return {
    id,
    username: `${id}@example.se`,
    firstName: 'Eva',
    lastName: 'Ek',
    enabled: true,
    attributes: { employeeId: ['YY1000'], jobTitle: ['Snickare'], officeLocation: ['Bygg'] },
    ...extra,
  }
}

function withManager(user: DirectoryUser, managerId: string): DirectoryUser {
  return { ...user, attributes: { ...user.attributes, managerId: [managerId] } }
}

function row(id: string, extra: Partial<UserRow> = {}): UserRow {
  return {
    id: `app-${id}`,
    keycloak_username: `${id}@example.se`,
    keycloak_id: id,
    name: 'Eva Ek',
    department: 'Bygg',
    title: 'Snickare',
    active: true,
    is_manager: false,
    manager_id: null,
    merged_into_user_id: null,
    ...extra,
  }
}

const plan = (directory: DirectoryUser[], rows: UserRow[]) => {
  let n = 0
  return planDirectorySync(directory, rows, () => `new-${++n}`)
}

describe('isEmployee', () => {
  it.each([
    [{ employeeId: ['YY1432'] }, true],
    [{ employeeId: [' yy1432 '] }, true],
    [{ employeeId: ['K1432'] }, false],
    [{ employeeId: ['1YY432'] }, false],
    [{}, false],
    [undefined, false],
  ])('%j → %s', (attributes, expected) => {
    expect(isEmployee(person('a', { attributes }))).toBe(expected)
  })

  it('leaves out disabled accounts', () => {
    expect(isEmployee(person('a', { enabled: false }))).toBe(false)
  })
})

describe('planDirectorySync', () => {
  it('creates only employees, with profile from the directory', () => {
    const result = plan([person('a'), person('b', { attributes: { employeeId: ['X1'] } })], [])
    expect(result.creates).toEqual([
      {
        id: 'new-1',
        keycloak_username: 'a@example.se',
        keycloak_id: 'a',
        name: 'Eva Ek',
        department: 'Bygg',
        title: 'Snickare',
      },
    ])
  })

  it('links employees to a manager who has never logged in', () => {
    const result = plan([withManager(person('a'), 'boss'), person('boss')], [])
    expect(result.managerLinks).toEqual([{ userId: 'new-1', managerId: 'new-2' }])
    expect(result.newManagerIds).toEqual(['new-2'])
  })

  it('counts employees whose manager has no app account', () => {
    const result = plan([withManager(person('a'), 'unknown')], [])
    expect(result.managerLinks).toEqual([])
    expect(result.managersMissing).toBe(1)
  })

  it('never makes someone their own manager', () => {
    const result = plan([withManager(person('a'), 'a')], [])
    expect(result.managerLinks).toEqual([])
    expect(result.newManagerIds).toEqual([])
  })

  it('changes nothing when everything already matches', () => {
    const result = plan(
      [withManager(person('a'), 'boss'), person('boss')],
      [row('a', { manager_id: 'app-boss' }), row('boss', { is_manager: true })],
    )
    expect(result).toEqual({
      employees: 2,
      creates: [],
      updates: [],
      managerLinks: [],
      newManagerIds: [],
      managersMissing: 0,
    })
  })

  it('updates changed values but never overwrites with empty ones', () => {
    const changed = person('a', {
      attributes: { employeeId: ['YY1000'], jobTitle: ['Chef'], officeLocation: [' '] },
    })
    expect(plan([changed], [row('a')]).updates).toEqual([{ id: 'app-a', patch: { title: 'Chef' } }])
  })

  it('matches an existing account on username regardless of case and stores the Keycloak id', () => {
    const existing = row('a', { keycloak_id: null, keycloak_username: 'A@Example.se' })
    const result = plan([person('a')], [existing])
    expect(result.creates).toEqual([])
    expect(result.updates).toEqual([{ id: 'app-a', patch: { keycloak_id: 'a' } }])
  })

  it('follows a changed username so the next login finds the same account', () => {
    const result = plan([person('a', { username: 'nytt.namn@example.se' })], [row('a')])
    expect(result.updates).toEqual([
      { id: 'app-a', patch: { keycloak_username: 'nytt.namn@example.se' } },
    ])
  })

  it('leaves merged accounts alone and links to the surviving manager account', () => {
    const merged = row('boss', { active: false, merged_into_user_id: 'app-kept', title: 'Gammal' })
    const kept = row('kept', { keycloak_id: null, keycloak_username: null })
    const result = plan(
      [withManager(person('a'), 'boss'), person('boss')],
      [row('a'), merged, kept],
    )
    expect(result.creates).toEqual([])
    expect(result.updates).toEqual([])
    expect(result.managerLinks).toEqual([{ userId: 'app-a', managerId: 'app-kept' }])
  })
})

describe('msUntilNextRun', () => {
  const hour = 3_600_000
  it('waits until 03:00 UTC the same day', () => {
    expect(msUntilNextRun(new Date('2026-12-29T01:00:00Z'))).toBe(2 * hour)
  })
  it('waits until the next day once 03:00 UTC has come', () => {
    expect(msUntilNextRun(new Date('2026-12-31T03:00:00Z'))).toBe(24 * hour)
  })
})

describe('listDirectoryUsers', () => {
  let server: Server
  let realmUrl: string
  let usersStatus = 200
  const all = Array.from({ length: 150 }, (_, i) => person(`u${i}`))

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url!, 'http://localhost')
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const send = (status: number, data: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(data))
        }
        if (url.pathname === '/realms/onecore/protocol/openid-connect/token') {
          const form = new URLSearchParams(body)
          const ok =
            form.get('grant_type') === 'client_credentials' &&
            form.get('client_id') === 'sync' &&
            form.get('client_secret') === 's3cret'
          return ok ? send(200, { access_token: 'tok' }) : send(401, {})
        }
        if (
          url.pathname === '/admin/realms/onecore/users' &&
          req.headers.authorization === 'Bearer tok' &&
          url.searchParams.get('briefRepresentation') === 'false'
        ) {
          const first = Number(url.searchParams.get('first'))
          return send(usersStatus, all.slice(first, first + Number(url.searchParams.get('max'))))
        }
        return send(404, {})
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    realmUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/realms/onecore`
  })
  afterAll(() => new Promise((resolve) => server.close(resolve)))
  afterEach(() => {
    usersStatus = 200
  })

  it('reads every page', async () => {
    const users = await listDirectoryUsers({ realmUrl, clientId: 'sync', clientSecret: 's3cret' })
    expect(users.map((u) => u.id)).toEqual(all.map((u) => u.id))
  })

  it('fails on a rejected secret without exposing it', async () => {
    const attempt = listDirectoryUsers({ realmUrl, clientId: 'sync', clientSecret: 'wrong-one' })
    await expect(attempt).rejects.toThrow('Keycloak token request failed: 401')
    await expect(attempt).rejects.not.toThrow('wrong-one')
  })

  it('fails when the service account may not list users', async () => {
    usersStatus = 403
    await expect(
      listDirectoryUsers({ realmUrl, clientId: 'sync', clientSecret: 's3cret' }),
    ).rejects.toThrow('Keycloak user list failed: 403')
  })
})
