import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type {
  Audit,
  Connection,
  Batch,
  Binding,
  Decision,
  Draft,
  EventRow,
  Item,
  Model,
  Prediction,
  Receipt,
  State,
} from './domain'

export type Tables = {
  clock: number
  draft: Draft
  binding: Binding
  batch: Batch
  decision: Decision
  request_item: Item
  model: Model
  audit: Audit
  event: EventRow & { population: string; received: number }
  receipt: Receipt
  connection: Connection & { secret: string }
  meta: string
}
export const uid = (prefix: string) => prefix + randomUUID().replaceAll('-', '').slice(0, 16)
export const digest = (input: unknown) =>
  createHash('sha256').update(JSON.stringify(input)).digest('hex')
export class Store {
  bindingId() {
    return uid('B')
  }
  db: DatabaseSync
  root: string
  constructor(
    public env: State['env'],
    file?: string,
  ) {
    const root = process.env.DECISION_DIR || join(process.cwd(), '.data')
    this.root = root
    if (!file) mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(file || join(root, env + '.sqlite'))
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;')
    this.tx(() => {
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 0) {
        for (const table of [
          'clock',
          'draft',
          'binding',
          'batch',
          'decision',
          'request_item',
          'model',
          'audit',
          'event',
          'receipt',
          'meta',
        ]) {
          this.db.exec(
            'CREATE TABLE ' +
              table +
              '(scope TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(scope,id))',
          )
        }
        this.db.exec(`
          CREATE UNIQUE INDEX one_activation ON decision(scope,json_extract(data,'$.player'));
          CREATE UNIQUE INDEX unique_run ON binding(json_extract(data,'$.config.property'),json_extract(data,'$.config.run'));
          CREATE INDEX event_player ON event(scope,json_extract(data,'$.player_key'));
          PRAGMA user_version=1;
        `)
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 1) {
        this.db.exec(
          `CREATE TABLE connection(scope TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),PRIMARY KEY(scope,id));PRAGMA user_version=2;`,
        )
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 2) {
        this.db.exec(`
          CREATE TABLE bound_prediction (
            binding_id TEXT NOT NULL, batch_id TEXT NOT NULL, player TEXT NOT NULL,
            data TEXT NOT NULL, PRIMARY KEY(binding_id, batch_id, player)
          ) WITHOUT ROWID;
        `)
        for (const b of this.all('binding')) {
          if (b.batch) this.indexBatch(b.id, b.batch)
        }
        this.db.exec('PRAGMA user_version=3')
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 3) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS contact_usage (
            binding TEXT NOT NULL, player TEXT NOT NULL, kind TEXT NOT NULL,
            policy TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL,
            day TEXT NOT NULL, cents INTEGER NOT NULL, uncertain INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(binding,player)
          ) WITHOUT ROWID;
          CREATE INDEX IF NOT EXISTS contact_window ON contact_usage(kind,player,at);
          CREATE INDEX IF NOT EXISTS contact_spend ON contact_usage(policy,day,action);
          PRAGMA user_version=4;
        `)
        this.indexHistoricalContacts()
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS decision_player ON decision(id,scope)')
    })
  }
  // Version 3 decisions and built-in samples predate pricing. Never infer historical costs.
  indexHistoricalContacts() {
    this.db.exec(`
          INSERT OR IGNORE INTO contact_usage
          SELECT d.scope,d.id,json_extract(b.data,'$.config.identityType'),json_extract(b.data,'$.config.id'),
            json_extract(d.data,'$.eval.action'),json_extract(d.data,'$.at'),
            date(json_extract(d.data,'$.at')/1000,'unixepoch','+8 hours'),0,
            json_extract(d.data,'$.write')='unknown'
          FROM decision d JOIN binding b ON b.scope='' AND b.id=d.scope
          WHERE json_extract(d.data,'$.write')!='rejected' AND json_extract(d.data,'$.eval.action')!='no_action';
    `)
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  now() {
    return this.env === 'simulation' ? (this.get('clock', 'time') ?? Date.now()) : Date.now()
  }
  // Only bound batches are immutable. Materialize them once in the binding transaction.
  indexBatch(binding: string, batch: string) {
    this.db
      .prepare(
        `
        INSERT INTO bound_prediction(binding_id, batch_id, player, data)
        SELECT b.scope, b.id, json_extract(r.value, '$.player'), r.value
        FROM batch b CROSS JOIN json_each(b.data, '$.rows') r
        WHERE b.scope = ? AND b.id = ?
      `,
      )
      .run(binding, batch)
  }
  prediction(binding: string, batch: string, player: string): Prediction | undefined {
    const row = this.db
      .prepare('SELECT data FROM bound_prediction WHERE binding_id=? AND batch_id=? AND player=?')
      .get(binding, batch, player)
    return row && JSON.parse(String(row.data))
  }
  get<K extends keyof Tables>(t: K, id: string, scope = ''): Tables[K] | undefined {
    const row = this.db.prepare('SELECT data FROM ' + t + ' WHERE scope=? AND id=?').get(scope, id)
    return row && JSON.parse(String(row.data))
  }
  all<K extends keyof Tables>(t: K, scope?: string): Tables[K][] {
    const rows = this.db
      .prepare(
        'SELECT data FROM ' + t + (scope === undefined ? '' : ' WHERE scope=?') + ' ORDER BY rowid',
      )
      .all(...(scope === undefined ? [] : [scope]))
    return rows.map((r) => JSON.parse(String(r.data)))
  }
  put<K extends keyof Tables>(t: K, id: string, v: Tables[K], scope = '') {
    this.db
      .prepare(
        'INSERT INTO ' + t + ' VALUES(?,?,?) ON CONFLICT(scope,id) DO UPDATE SET data=excluded.data',
      )
      .run(scope, id, JSON.stringify(v))
  }
  log(message: string, scope: string) {
    this.put('audit', uid('A'), { message, at: this.now() }, scope)
  }
  model(scope: string): Model {
    const row = this.db
      .prepare('SELECT data FROM model WHERE scope=? ORDER BY rowid DESC LIMIT 1')
      .get(scope)
    return row
      ? JSON.parse(String(row.data))
      : { id: 'M000', params: {}, at: this.now(), n: 0, manifest: [] }
  }
}
