import { ChangesService, sortableFields } from './changes.service.js'

interface StoredChange {
  _id: string
  sequence: number
  typeName: string
  user: string
  createdAt: Date
}

/** Twelve changes, all equal in type, user and date */
const stored: StoredChange[] = Array.from({ length: 12 }, (_, i) => ({
  _id: `id${String(i).padStart(2, '0')}`,
  sequence: i + 1,
  typeName: 'TypeChange',
  user: 'curator@example.org',
  createdAt: new Date('2026-01-01T00:00:00Z'),
}))

/**
 * Stands in for the change collection. As MongoDB documents, the order of
 * documents that are equal on every sort key may differ from query to query.
 */
function changeCollection() {
  let queries = 0
  return {
    find() {
      const start = (queries++ * 5) % stored.length
      let docs = [...stored.slice(start), ...stored.slice(0, start)]
      const cursor = {
        sort(spec: Partial<Record<keyof StoredChange, 1 | -1>>) {
          const keys = Object.entries(spec) as [keyof StoredChange, 1 | -1][]
          docs.sort((a, b) => {
            for (const [key, direction] of keys) {
              if (a[key] < b[key]) {
                return -direction
              }
              if (a[key] > b[key]) {
                return direction
              }
            }
            return 0
          })
          return cursor
        },
        skip(count: number) {
          docs = docs.slice(count)
          return cursor
        },
        limit(count: number) {
          docs = docs.slice(0, count)
          return cursor
        },
        exec: () => Promise.resolve(docs),
      }
      return cursor
    },
    countDocuments: () => ({ exec: () => Promise.resolve(stored.length) }),
  }
}

describe('ChangesService.findAll paging', () => {
  it('covers every sortable field', () => {
    expect(sortableFields.size).toBeGreaterThanOrEqual(4)
    expect([...sortableFields]).toEqual(
      expect.arrayContaining(['sequence', 'typeName', 'user', 'createdAt']),
    )
  })

  it.each([...sortableFields])(
    'returns each change exactly once when sorted by %s',
    async (sortField) => {
      const service = new ChangesService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        changeCollection() as never,
        {} as never,
        {} as never,
        {} as never,
      )

      const seen: number[] = []
      for (const page of ['0', '1', '2']) {
        const { changes } = await service.findAll({
          page,
          pageSize: '4',
          sortField,
        })
        seen.push(...changes.map((change) => change.sequence))
      }

      expect(seen.sort((a, b) => a - b)).toEqual(stored.map((c) => c.sequence))
    },
  )
})
