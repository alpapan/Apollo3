import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals'

import OntologyStore from '.'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

jest.setTimeout(120_000)

const localPath = path.resolve(
  __dirname,
  '../../../test_data/goslim_generic.json',
)
const ontologyVersion = 'bulk load test'

// fake-indexeddb is the external boundary here: record how many `add` requests
// on each store are outstanding at once. A load that awaits every record before
// issuing the next keeps one request in flight, and pays one event-loop round
// trip per record; a load that queues its records inside the transaction keeps
// many in flight.
const maxInFlight = new Map<string, number>()
const inFlight = new Map<string, number>()
const openDbs: { close(): void }[] = []
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalAdd = IDBObjectStore.prototype.add

beforeEach(() => {
  maxInFlight.clear()
  inFlight.clear()
  IDBObjectStore.prototype.add = function add(
    this: IDBObjectStore,
    ...args: Parameters<IDBObjectStore['add']>
  ) {
    const store = this.name
    const request = originalAdd.apply(this, args)
    const now = (inFlight.get(store) ?? 0) + 1
    inFlight.set(store, now)
    maxInFlight.set(store, Math.max(maxInFlight.get(store) ?? 0, now))
    const settle = () => {
      inFlight.set(store, (inFlight.get(store) ?? 1) - 1)
    }
    request.addEventListener('success', settle)
    request.addEventListener('error', settle)
    return request
  }
})

afterEach(async () => {
  IDBObjectStore.prototype.add = originalAdd
  for (const db of openDbs.splice(0)) {
    db.close()
  }
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(
      `Apollo Ontology "Gene Ontology" "${ontologyVersion}"`,
    )
    request.addEventListener('success', () => {
      resolve()
    })
    request.addEventListener('error', () => {
      resolve()
    })
  })
})

describe('OntologyStore loading an ontology into IndexedDB', () => {
  it('queues node and edge records inside the load transaction instead of awaiting each one', async () => {
    const store = new OntologyStore(
      'Gene Ontology',
      ontologyVersion,
      { locationType: 'LocalPathLocation', localPath },
      {},
    )
    openDbs.push(await store.db)

    expect(await store.termCount()).toBeGreaterThan(1)
    expect(maxInFlight.get('nodes')).toBeGreaterThan(1)
    expect(maxInFlight.get('edges')).toBeGreaterThan(1)
  })

  it('records where the load time went in the database meta timings', async () => {
    const store = new OntologyStore(
      'Gene Ontology',
      ontologyVersion,
      { locationType: 'LocalPathLocation', localPath },
      {},
    )
    const db = await store.db
    openDbs.push(db)

    const [meta] = await db.transaction('meta').objectStore('meta').getAll()
    const { timings } = meta
    expect(timings.load).toBeGreaterThanOrEqual(0)
    expect(timings.words).toBeGreaterThanOrEqual(0)
    expect(timings.queue).toBeGreaterThanOrEqual(timings.words ?? Infinity)
    expect(timings.commit).toBeGreaterThanOrEqual(0)
    expect(timings.load).toBeGreaterThanOrEqual(
      (timings.queue ?? Infinity) + (timings.commit ?? Infinity) - 1,
    )
  })
})
