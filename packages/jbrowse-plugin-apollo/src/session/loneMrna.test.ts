import type { AnnotationFeatureSnapshot } from '@apollo-annotation/mst'
import {
  AddFeatureChange,
  CoreValidation,
  DeleteFeatureChange,
  TypeChange,
  validationRegistry,
} from '@apollo-annotation/shared'
import type PluginManager from '@jbrowse/core/PluginManager'
import { ConfigurationSchema } from '@jbrowse/core/configuration'
import { destroy, types } from '@jbrowse/mobx-state-tree'
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { openDb } from '../BackendDrivers/LocalDriver/db'

import type { ClientDataStoreModel } from './ClientDataStore'
import {
  compress,
  handleApolloFeaturesUrlParam,
  toUrlSafeBase64,
} from './handleApolloFeaturesUrlParam'
import { extendSession } from './session'

const REF = 'ctgA'

function localAssembly(name: string) {
  return {
    name,
    regions: [{ assemblyName: name, refName: REF, start: 0, end: 10_000 }],
    getCanonicalRefName: (refName: string) => refName,
    configuration: { sequence: { metadata: { apollo: true } } },
  }
}
const assemblyManager = {
  assemblies: [],
  get: localAssembly,
  waitForAssembly: (name: string) => Promise.resolve(localAssembly(name)),
}

const BaseSession = types
  .model({
    id: types.identifier,
    name: types.string,
    views: types.array(types.frozen()),
  })
  .volatile(() => ({
    // So that `getSession()` recognises this as a session
    rpcManager: {},
    configuration: {},
    assemblyManager,
    notifications: [] as string[],
  }))
  .actions((self) => ({
    notify(message: string) {
      self.notifications.push(message)
    },
  }))
const Session = extendSession(
  {
    evaluateExtensionPoint: (_name: string, value: unknown) => value,
  } as PluginManager,
  BaseSession as never,
)
const pluginConfiguration = ConfigurationSchema('ApolloPlugin', {
  hasRole: { type: 'boolean', defaultValue: true },
  featureTypeOntologyName: {
    type: 'string',
    defaultValue: 'Sequence Ontology',
  },
})
const Root = types.model({ session: Session }).volatile(() => ({
  internetAccounts: [],
  jbrowse: { configuration: { ApolloPlugin: pluginConfiguration.create() } },
}))

let root: ReturnType<typeof Root.create>
let store: ClientDataStoreModel
let assembly: string
let count = 0
let savedLocation: PropertyDescriptor | undefined

beforeEach(() => {
  savedLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { href: 'http://localhost/' },
  })
  root = Root.create({
    session: { id: 'session', name: 'session', views: [] },
  } as never)
  store = (root.session as unknown as { apolloDataStore: ClientDataStoreModel })
    .apolloDataStore
  count += 1
  assembly = `loneMrna${count}`
})

afterEach(() => {
  destroy(root)
  if (savedLocation) {
    Object.defineProperty(globalThis, 'location', savedLocation)
  } else {
    Reflect.deleteProperty(globalThis, 'location')
  }
})

function feature(
  _id: string,
  type: string,
  children?: AnnotationFeatureSnapshot[],
): AnnotationFeatureSnapshot {
  return {
    _id,
    refSeq: REF,
    type,
    min: 10,
    max: 90,
    strand: 1,
    attributes: {},
    ...(children && {
      children: Object.fromEntries(children.map((c) => [c._id, c])),
    }),
  }
}

type Shape = [string, string[]]

/** What a reload of the page would find. */
async function saved(): Promise<Shape[]> {
  const db = await openDb(assembly, [REF])
  const features = (await db.getAll(
    `features-${REF}`,
  )) as AnnotationFeatureSnapshot[]
  db.close()
  return features.map((f) => [
    f.type,
    Object.values(f.children ?? {}).map((c) => c.type),
  ])
}

function shown(): Shape[] {
  const features = store.assemblies.get(assembly)?.refSeqs.get(REF)?.features
  return [...(features?.values() ?? [])].map((f) => [
    f.type,
    [...(f.children?.values() ?? [])].map((c: { type: string }) => c.type),
  ])
}

async function expectBoth(shape: Shape[]) {
  expect(shown()).toEqual(shape)
  expect(await saved()).toEqual(shape)
}

function add(
  addedFeature: AnnotationFeatureSnapshot,
  parentFeatureId?: string,
) {
  return store.changeManager.submit(
    new AddFeatureChange({
      typeName: 'AddFeatureChange',
      assembly,
      changedIds: [parentFeatureId ?? addedFeature._id],
      addedFeature,
      parentFeatureId,
    }),
  )
}

/** An mRNA that stood alone before genes were made with them. */
async function putLoneMrna() {
  const mrna = feature('m1', 'mRNA')
  store.addFeature(assembly, mrna)
  const db = await openDb(assembly, [REF])
  await db.put(`features-${REF}`, mrna, 'm1')
  db.close()
  return mrna
}

describe('an mRNA with no gene, in the browser', () => {
  it('gets a gene when it is added, and undo and redo carry both', async () => {
    await add(feature('m1', 'mRNA'))
    await expectBoth([['gene', ['mRNA']]])
    await store.changeManager.undoLastChange()
    await expectBoth([])
    await store.changeManager.redoLastChange()
    await expectBoth([['gene', ['mRNA']]])
  })

  it('gets a gene when a type change makes it an mRNA, and undo and redo carry both', async () => {
    await add(feature('t1', 'transcript', [feature('e1', 'exon')]))
    await store.changeManager.submit(
      new TypeChange({
        typeName: 'TypeChange',
        assembly,
        changedIds: ['t1'],
        featureId: 't1',
        oldType: 'transcript',
        newType: 'mRNA',
      }),
    )
    await expectBoth([['gene', ['mRNA']]])
    await store.changeManager.undoLastChange()
    await expectBoth([['transcript', ['exon']]])
    await store.changeManager.redoLastChange()
    await expectBoth([['gene', ['mRNA']]])
  })

  it('gets a gene when a coding sequence is added to a transcript, and undo takes both away', async () => {
    await add(feature('t1', 'transcript', [feature('e1', 'exon')]))
    await add(feature('c1', 'CDS'), 't1')
    await expectBoth([['gene', ['transcript']]])
    await store.changeManager.undoLastChange()
    await expectBoth([['transcript', ['exon']]])
  })

  it('gets a gene when a child of a transcript is changed to CDS, and undo and redo carry both', async () => {
    await add(feature('t1', 'transcript', [feature('e1', 'exon')]))
    await store.changeManager.submit(
      new TypeChange({
        typeName: 'TypeChange',
        assembly,
        changedIds: ['e1'],
        featureId: 'e1',
        oldType: 'exon',
        newType: 'CDS',
      }),
    )
    await expectBoth([['gene', ['transcript']]])
    await store.changeManager.undoLastChange()
    await expectBoth([['transcript', ['exon']]])
    await store.changeManager.redoLastChange()
    await expectBoth([['gene', ['transcript']]])
  })

  it('gets a gene when it is added beneath a parent that is not a gene, and undo and redo carry both', async () => {
    await add(feature('r1', 'region'))
    await add(feature('m1', 'mRNA'), 'r1')
    await expectBoth([['region', ['gene']]])
    await store.changeManager.undoLastChange()
    await expectBoth([['region', []]])
    await store.changeManager.redoLastChange()
    await expectBoth([['region', ['gene']]])
  })

  it('gets a gene when its gene is changed to another type, and undo takes it away', async () => {
    await add(feature('g1', 'gene', [feature('m1', 'mRNA')]))
    await store.changeManager.submit(
      new TypeChange({
        typeName: 'TypeChange',
        assembly,
        changedIds: ['g1'],
        featureId: 'g1',
        oldType: 'gene',
        newType: 'region',
      }),
    )
    await expectBoth([['region', ['gene']]])
    await store.changeManager.undoLastChange()
    await expectBoth([['gene', ['mRNA']]])
    await store.changeManager.redoLastChange()
    await expectBoth([['region', ['gene']]])
  })

  it('is left beneath a pseudogene', async () => {
    await add(feature('p1', 'pseudogene'))
    await add(feature('m1', 'mRNA'), 'p1')
    await expectBoth([['pseudogene', ['mRNA']]])
  })

  it('leaves no empty gene when its deletion is undone and done again', async () => {
    const mrna = await putLoneMrna()
    await store.changeManager.submit(
      new DeleteFeatureChange({
        typeName: 'DeleteFeatureChange',
        assembly,
        changedIds: ['m1'],
        deletedFeature: mrna,
      }),
    )
    await store.changeManager.undoLastChange()
    await expectBoth([['gene', ['mRNA']]])
    await store.changeManager.redoLastChange()
    await expectBoth([])
  })

  it('is left alone when it stood alone before and another part of it is edited', async () => {
    await putLoneMrna()
    await add(feature('e1', 'exon'), 'm1')
    await expectBoth([['mRNA', ['exon']]])
  })

  it('is not given a gene by a change received from the server', async () => {
    await store.changeManager.submit(
      new AddFeatureChange({
        typeName: 'AddFeatureChange',
        assembly,
        changedIds: ['m1'],
        addedFeature: feature('m1', 'mRNA'),
      }),
      { submitToBackend: false },
    )
    expect(shown()).toEqual([['mRNA', []]])
  })

  const fromUrl: [string, AnnotationFeatureSnapshot, Shape][] = [
    ['an mRNA', feature('m1', 'mRNA'), ['gene', ['mRNA']]],
    // Its stored gene holds `strand: undefined`
    [
      'an mRNA with no strand',
      { ...feature('m1', 'mRNA'), strand: undefined },
      ['gene', ['mRNA']],
    ],
    [
      'an mRNA beneath a region',
      feature('r1', 'region', [feature('m1', 'mRNA')]),
      ['region', ['gene']],
    ],
  ]

  it('covers every feature opened from the URL parameter', () => {
    expect(fromUrl.map(([name]) => name)).toEqual([
      'an mRNA',
      'an mRNA with no strand',
      'an mRNA beneath a region',
    ])
  })

  it.each(fromUrl)(
    'adds %s once from the URL parameter, however often the page is opened',
    async (_name, urlFeature, shape) => {
      const encoded = toUrlSafeBase64(
        await compress({ [assembly]: [urlFeature] }),
      )
      const open = () =>
        handleApolloFeaturesUrlParam(
          encoded,
          store,
          assemblyManager as never,
          root.session as never,
        )
      await open()
      await open()
      expect(await saved()).toEqual([shape])
    },
  )
})

async function putFeature(type: string) {
  const held = feature('f1', type)
  store.addFeature(assembly, held)
  const db = await openDb(assembly, [REF])
  await db.put(`features-${REF}`, held, 'f1')
  db.close()
}

function retype(oldType: string, newType: string) {
  return new TypeChange({
    typeName: 'TypeChange',
    assembly,
    changedIds: ['f1'],
    featureId: 'f1',
    oldType,
    newType,
  })
}

describe('a type outside the accepted terms, in the browser', () => {
  const core = new CoreValidation()

  beforeEach(() => {
    validationRegistry.registerValidation(core)
  })
  afterEach(() => {
    validationRegistry.validations.delete(core)
  })

  it('comes back when a change from it is undone', async () => {
    await putFeature('imported_type')
    await store.changeManager.submit(retype('imported_type', 'gene'))
    await expectBoth([['gene', []]])
    await store.changeManager.undoLastChange()
    await expectBoth([['imported_type', []]])
  })

  it('is applied from a change the server has already accepted', async () => {
    await putFeature('gene')
    await store.changeManager.submit(retype('gene', 'imported_type'), {
      submitToBackend: false,
    })
    expect(shown()).toEqual([['imported_type', []]])
  })
})
