import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { check, DomainError, type AudienceGroup, type AudienceSync } from './domain'
import { digest } from './store'

const execute = promisify(execFile)
export type Target = { host: string; project: string; entity: string; accounts: Set<string> }
export function taTarget(): Target | undefined {
  const {
    TA_CLUSTER_ENABLED,
    TA_CLUSTER_HOST: host,
    TA_CLUSTER_PROJECT_ID: project,
    TA_CLUSTER_ENTITY_ID: entity,
  } = process.env
  if (
    TA_CLUSTER_ENABLED !== 'yes' ||
    !host ||
    !project ||
    !entity ||
    !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(host) ||
    !/^\d+$/.test(project) ||
    !/^\d+$/.test(entity)
  )
    return
  const accounts = new Set((process.env.TA_CLUSTER_ACCOUNTS ?? '').split(',').filter(Boolean))
  if (!accounts.size) return
  return { host, project, entity, accounts }
}
export type Command = (args: string[]) => Promise<unknown>
export async function cli(args: string[], timeout = 20000) {
  try {
    const { stdout } = await execute('ae-cli', args, { timeout, maxBuffer: 4 * 1024 * 1024 })
    const response = JSON.parse(stdout)
    if (response._notice?.host_compat)
      console.warn('AE CLI host compatibility notice', response._notice.host_compat)
    if (!response.ok) throw Error()
    return response.data as unknown
  } catch {
    // Do not expose raw CLI arguments, account IDs, access tokens or stderr.
    throw new DomainError('TA_CLI_FAILED')
  }
}
const inventory = z.object({
  items: z.array(z.object({ cluster_name: z.string(), id: z.number(), remarks: z.string().nullish() })),
  has_more: z.boolean(),
})
const detail = z.object({
  result: z.object({
    clusters: z.array(
      z.object({
        id: z.number(),
        cluster_name: z.string(),
        entity_id: z.number(),
        project_id: z.number(),
        progress: z.number(),
        users_num: z.number().nullish(),
        refresh_status: z.string().nullish(),
        result_freshness: z.object({ is_stale: z.boolean().nullable() }).optional(),
      }),
    ),
  }),
})
const memberList = z.object({
  has_more: z.boolean(),
  items: z.array(z.object({ '#account_id': z.string() })),
})
export function sameMembers(expected: string[], actual: string[]) {
  const unique = new Set(actual)
  return (
    expected.length === actual.length &&
    unique.size === expected.length &&
    expected.every((id) => unique.has(id))
  )
}
export class TaClusters {
  constructor(
    readonly target: Target,
    private run: Command = cli,
  ) {}
  private call(...args: string[]) {
    return this.run([
      'analysis',
      ...args,
      '--project-id',
      this.target.project,
      '--host',
      this.target.host,
    ])
  }
  async preflight() {
    const props = z.object({
      entity_column: z.literal('#user_id'),
      match_mode: z.literal('user_property'),
      association_properties: z.array(z.object({ name: z.string() })),
    })
    const info = props.parse(
      await this.call('entity', 'id-import-options', '--entity-id', this.target.entity),
    )
    check(
      info.association_properties.some((x) => x.name === '#account_id'),
      'TA_ID_UNSUPPORTED',
    )
  }
  private async find(name: string) {
    const list = inventory.parse(
      await this.call('user-cluster', 'list', '--queries', JSON.stringify([name]), '--limit', '200'),
    )
    check(!list.has_more, 'TA_LIST_INCOMPLETE')
    return list.items.find((x) => x.cluster_name === name)
  }
  async replace(
    g: AudienceGroup,
    ids: string[],
    owner: string,
    batch: string,
    guard: () => void,
    history: AudienceSync[],
  ) {
    const current = await this.find(g.name)
    const marker = 'AI Decision ' + owner + ' / '
    const stamp = marker + batch
    const known = history.flatMap((job) => job.groups).find((x) => x.name === g.name && x.remoteId)
    check(!known || current?.id === known.remoteId, 'TA_OWNERSHIP')
    check(
      !current ||
        current.remarks === stamp ||
        history.some((job) => current.remarks === marker + job.batch),
      'TA_OWNERSHIP',
    )
    // A lost response can be resumed by verifying the stamped upload instead of re-creating it.
    if (current?.remarks !== stamp) {
      const dir = await mkdtemp(join(tmpdir(), 'ta-decision-'))
      try {
        const file = join(dir, 'accounts.csv')
        // An ID import requires a nonempty file. A reserved, nonmatching value replaces stale membership.
        const rows = ids.length ? ids : ['__empty_' + digest([g.name, batch]).slice(0, 32)]
        await writeFile(file, rows.join('\n') + '\n', { mode: 0o600 })
        guard()
        await this.call(
          'user-cluster',
          current ? 'update-id' : 'create-id',
          ...(current ? [] : ['--entity-id', this.target.entity]),
          '--cluster-name',
          g.name,
          '--display-name',
          g.display,
          '--association-property',
          '#account_id',
          '--input-file',
          file,
          '--remarks',
          stamp,
        )
      } finally {
        await rm(dir, { force: true, recursive: true })
      }
    }
    for (let i = 0; i < 10; i++) {
      guard()
      if (i) await sleep(1000)
      const result = detail.parse(
        await this.call('user-cluster', 'get', '--cluster-names', JSON.stringify([g.name])),
      )
      const entry = result.result.clusters.find((x) => x.cluster_name === g.name)
      if (!entry) continue
      check(
        String(entry.entity_id) === this.target.entity &&
          String(entry.project_id) === this.target.project &&
          (!current || current.id === entry.id),
        'TA_TARGET_CHANGED',
      )
      if (
        entry.progress !== 100 ||
        entry.result_freshness?.is_stale === true ||
        (entry.refresh_status && entry.refresh_status !== 'success')
      )
        continue
      if (entry.users_num !== ids.length) throw new DomainError('TA_COUNT_MISMATCH')
      const verified = await this.find(g.name)
      check(verified?.id === entry.id && verified.remarks === stamp, 'TA_OWNERSHIP')
      if (ids.length) {
        const members = memberList.parse(
          await this.call(
            'user-cluster-member',
            'list',
            '--cluster-name',
            g.name,
            '--fields',
            '["#account_id"]',
            '--use-cache',
            'false',
            '--preview-rows',
            String(ids.length + 1),
          ),
        )
        check(
          !members.has_more &&
            sameMembers(
              ids,
              members.items.map((r) => r['#account_id']),
            ),
          'TA_MEMBERS_MISMATCH',
        )
      }
      return entry.id
    }
    throw new DomainError('TA_NOT_READY')
  }
}
