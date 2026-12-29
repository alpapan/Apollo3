import type { AnnotationFeatureSnapshot } from '@apollo-annotation/mst'
import {
  Assembly,
  Change,
  Check,
  CheckResult,
  Feature,
  type FeatureDocument,
  FeatureSchema,
  File,
  JBrowseConfig,
  RefSeq,
  RefSeqChunk,
  type RefSeqDocument,
  User,
} from '@apollo-annotation/schemas'
import {
  AddFeatureChange,
  type AddFeatureChangeDetails,
  TypeChange,
} from '@apollo-annotation/shared'
import type { GFF3Feature } from '@gmod/gff'
import { getModelToken } from '@nestjs/mongoose'
import { Test, type TestingModule } from '@nestjs/testing'
import mongoose, { type ClientSession } from 'mongoose'

import { CountersService } from '../counters/counters.service.js'
import { FilesService } from '../files/files.service.js'
import { MessagesGateway } from '../messages/messages.gateway.js'
import { PluginsService } from '../plugins/plugins.service.js'

import { ChangeHandlersService } from './changeHandlers.service.js'

const ASSEMBLY = '64b000000000000000000001'
const REF_SEQ = '64b000000000000000000002'
const TOP = '64b000000000000000000003'
const EXON = '64b000000000000000000004'
const CDS = '64b000000000000000000005'
const GENE = '64b000000000000000000006'
const SECOND = '64b000000000000000000007'

const FeatureDocumentModel = mongoose.model<Feature>(
  'LoneMrnaFeature',
  FeatureSchema,
)

type Query<T> = Promise<T> & {
  session: () => Query<T>
  exec: () => Promise<T>
}

/** A query of the model: it can be awaited, or given a session and run. */
function chain<T>(value: T): Query<T> {
  const query: Query<T> = Object.assign(Promise.resolve(value), {
    session: () => query,
    exec: () => Promise.resolve(value),
  })
  return query
}

/** Real documents in a Map; stands in for the MongoDB collection only. */
function makeCollection(initial: object[] = []) {
  const stored = new Map<string, FeatureDocument>()
  const add = (plain: object) => {
    const doc = new FeatureDocumentModel(plain) as unknown as FeatureDocument
    Object.assign(doc, { save: () => Promise.resolve(doc) })
    stored.set(String(doc._id), doc)
    return doc
  }
  for (const plain of initial) {
    add(plain)
  }
  return {
    stored,
    model: {
      findOne: ({ allIds }: { allIds: string }) =>
        chain([...stored.values()].find((d) => d.allIds.includes(allIds))),
      findById: (id: string) => chain(stored.get(id)),
      findByIdAndDelete: (id: unknown) => {
        const doc = stored.get(String(id))
        stored.delete(String(id))
        return chain(doc)
      },
      create: (plains: object[]) =>
        Promise.resolve(plains.map((plain) => add(plain))),
    },
  }
}

async function makeService(initial: object[] = []) {
  const { model, stored } = makeCollection(initial)
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      ChangeHandlersService,
      { provide: getModelToken(Feature.name), useValue: model },
      {
        provide: getModelToken(Assembly.name),
        useValue: { findById: () => chain({ _id: ASSEMBLY }) },
      },
      {
        provide: getModelToken(RefSeq.name),
        useValue: { findById: () => chain({ _id: REF_SEQ }) },
      },
      { provide: getModelToken(CheckResult.name), useValue: {} },
      { provide: getModelToken(RefSeqChunk.name), useValue: {} },
      { provide: getModelToken(File.name), useValue: {} },
      { provide: getModelToken(User.name), useValue: {} },
      { provide: getModelToken(JBrowseConfig.name), useValue: {} },
      { provide: getModelToken(Change.name), useValue: {} },
      { provide: getModelToken(Check.name), useValue: {} },
      { provide: FilesService, useValue: {} },
      { provide: CountersService, useValue: {} },
      { provide: PluginsService, useValue: {} },
      { provide: MessagesGateway, useValue: {} },
    ],
  }).compile()
  return {
    service: module.get<ChangeHandlersService>(ChangeHandlersService),
    /** Every stored document as [type, [child types]] */
    shape: () =>
      [...stored.values()].map((d) => [
        d.type,
        [...(d.children?.values() ?? [])].map((c) => c.type),
      ]),
    only: () => {
      expect(stored.size).toBe(1)
      const [document] = [...stored.values()]
      return document
    },
  }
}

const context = { session: {} as ClientSession, user: 'curator@x.y-7' }

function feature(
  _id: string,
  type: string,
  children?: AnnotationFeatureSnapshot[],
): AnnotationFeatureSnapshot {
  return {
    _id,
    refSeq: REF_SEQ,
    type,
    min: 10,
    max: 90,
    strand: -1,
    ...(children && {
      children: Object.fromEntries(children.map((c) => [c._id, c])),
    }),
  }
}

function stored(top: AnnotationFeatureSnapshot, ids: string[]) {
  return { ...top, allIds: ids, status: 0, user: 'importer@x.y-3' }
}

function addChange(details: AddFeatureChangeDetails) {
  return new AddFeatureChange({
    typeName: 'AddFeatureChange',
    assembly: ASSEMBLY,
    changedIds: [details.parentFeatureId ?? details.addedFeature._id],
    ...details,
  })
}

function typeChange(
  featureId: string,
  oldType: string,
  newType: string,
  genes?: { geneId: string; mrnaId: string }[],
) {
  return new TypeChange({
    typeName: 'TypeChange',
    assembly: ASSEMBLY,
    changedIds: [featureId],
    featureId,
    oldType,
    newType,
    genes,
  })
}

describe('a feature added at the top level', () => {
  it.each([
    ['an mRNA', feature(TOP, 'mRNA'), ['gene', ['mRNA']]],
    [
      'a type beneath mRNA',
      feature(TOP, 'polycistronic_mRNA'),
      ['gene', ['polycistronic_mRNA']],
    ],
    [
      'a transcript with a coding sequence',
      feature(TOP, 'transcript', [feature(CDS, 'CDS')]),
      ['gene', ['transcript']],
    ],
    [
      'a transcript with none',
      feature(TOP, 'transcript', [feature(EXON, 'exon')]),
      ['transcript', ['exon']],
    ],
    [
      'a gene',
      feature(GENE, 'gene', [feature(TOP, 'mRNA')]),
      ['gene', ['mRNA']],
    ],
    ['another type', feature(TOP, 'tRNA'), ['tRNA', []]],
  ])('%s', async (_name, addedFeature, expected) => {
    const { service, shape } = await makeService()
    await service.AddFeatureChange(addChange({ addedFeature }), context)
    expect(shape()).toEqual([expected])
  })

  it('gives the gene the place of its mRNA and lists every ID', async () => {
    const { service, only } = await makeService()
    const change = addChange({
      addedFeature: feature(TOP, 'mRNA', [feature(EXON, 'exon')]),
    })
    await service.AddFeatureChange(change, context)
    const gene = only()
    expect([gene.min, gene.max, gene.strand]).toEqual([10, 90, -1])
    expect(gene.allIds).toEqual([String(gene._id), TOP, EXON])
    expect(change.changedIds).toEqual([String(gene._id), TOP])
  })

  it('makes the gene for a copied mRNA, and keeps the person who copied it', async () => {
    const { service, only } = await makeService()
    await service.AddFeatureChange(
      addChange({
        addedFeature: feature(TOP, 'mRNA'),
        copyFeature: true,
        allIds: [TOP],
      }),
      context,
    )
    const gene = only()
    expect(gene.type).toBe('gene')
    expect(gene.allIds).toEqual([String(gene._id), TOP])
    expect(gene.user).toBe(context.user)
  })
})

describe('a feature that becomes an mRNA', () => {
  it('is placed beneath a new gene when its type is changed, and taken out again by the inverse', async () => {
    const { only, service, shape } = await makeService([
      stored(feature(TOP, 'transcript', [feature(EXON, 'exon')]), [TOP, EXON]),
    ])
    const change = typeChange(TOP, 'transcript', 'mRNA')
    await service.TypeChange(change, context)
    const gene = only()
    expect(shape()).toEqual([['gene', ['mRNA']]])
    expect(gene.allIds).toEqual([String(gene._id), TOP, EXON])
    expect(gene.user).toBe('importer@x.y-3')
    expect(change.changes[0]?.genes).toEqual([
      { geneId: String(gene._id), mrnaId: TOP },
    ])

    await service.TypeChange(change.getInverse(), context)
    expect(shape()).toEqual([['transcript', ['exon']]])
    expect(only().allIds).toEqual([TOP, EXON])
    expect(String(only()._id)).toBe(TOP)
  })

  it('uses the gene ID the browser sent', async () => {
    const { only, service } = await makeService([
      stored(feature(TOP, 'transcript'), [TOP]),
    ])
    await service.TypeChange(
      typeChange(TOP, 'transcript', 'mRNA', [{ geneId: GENE, mrnaId: TOP }]),
      context,
    )
    expect(String(only()._id)).toBe(GENE)
  })

  it('drops a gene ID that is not needed', async () => {
    const { service, shape } = await makeService([
      stored(feature(TOP, 'transcript'), [TOP]),
    ])
    const change = typeChange(TOP, 'transcript', 'tRNA', [
      { geneId: GENE, mrnaId: TOP },
    ])
    await service.TypeChange(change, context)
    expect(shape()).toEqual([['tRNA', []]])
    expect(change.changes[0]?.genes).toBeUndefined()
  })

  it('stays where it is beneath a gene', async () => {
    const { service, shape } = await makeService([
      stored(feature(GENE, 'gene', [feature(TOP, 'transcript')]), [GENE, TOP]),
    ])
    await service.TypeChange(typeChange(TOP, 'transcript', 'mRNA'), context)
    expect(shape()).toEqual([['gene', ['mRNA']]])
  })

  it('leaves the gene in place on undo when it holds another transcript', async () => {
    const { service, shape } = await makeService([
      stored(feature(TOP, 'transcript'), [TOP]),
    ])
    const change = typeChange(TOP, 'transcript', 'mRNA', [
      { geneId: GENE, mrnaId: TOP },
    ])
    await service.TypeChange(change, context)
    await service.AddFeatureChange(
      addChange({
        addedFeature: feature(SECOND, 'mRNA'),
        parentFeatureId: GENE,
      }),
      context,
    )
    await service.TypeChange(change.getInverse(), context)
    expect(shape()).toEqual([['gene', ['transcript', 'mRNA']]])
  })

  it('is placed beneath a new gene when a coding sequence is added to a transcript', async () => {
    const { service, shape } = await makeService([
      stored(feature(TOP, 'transcript'), [TOP]),
    ])
    await service.AddFeatureChange(
      addChange({ addedFeature: feature(CDS, 'CDS'), parentFeatureId: TOP }),
      context,
    )
    expect(shape()).toEqual([['gene', ['transcript']]])
  })
})

describe('a transcript whose child is changed to a coding sequence', () => {
  it('is placed beneath a new gene, and undo and redo carry the gene', async () => {
    const { only, service, shape } = await makeService([
      stored(feature(TOP, 'transcript', [feature(EXON, 'exon')]), [TOP, EXON]),
    ])
    const change = typeChange(EXON, 'exon', 'CDS')
    await service.TypeChange(change, context)
    expect(shape()).toEqual([['gene', ['transcript']]])
    expect(only().allIds).toEqual([String(only()._id), TOP, EXON])
    expect(change.changes[0]?.genes).toEqual([
      { geneId: String(only()._id), mrnaId: TOP },
    ])

    const undo = change.getInverse()
    await service.TypeChange(undo, context)
    expect(shape()).toEqual([['transcript', ['exon']]])
    expect(only().allIds).toEqual([TOP, EXON])

    await service.TypeChange(undo.getInverse(), context)
    expect(shape()).toEqual([['gene', ['transcript']]])
  })
})

/** Every stored feature as a tree of types */
function tree(node: {
  type: string
  children?: Map<string, unknown> | Record<string, unknown>
}): unknown[] {
  const children =
    node.children instanceof Map
      ? [...node.children.values()]
      : Object.values(node.children ?? {})
  return [node.type, ...children.map((c) => tree(c as never))]
}

function gffLine(type: string, id: string, child_features: unknown[] = []) {
  return {
    seq_id: 'ctgA',
    source: null,
    type,
    start: 11,
    end: 90,
    score: null,
    strand: '+',
    phase: null,
    attributes: { ID: [id] },
    child_features,
    derived_features: [],
  }
}

describe('an mRNA beneath a parent that is not a gene', () => {
  it('gets a gene when it is added there', async () => {
    const { only, service } = await makeService([
      stored(feature(TOP, 'region'), [TOP]),
    ])
    const change = addChange({
      addedFeature: feature(SECOND, 'mRNA'),
      parentFeatureId: TOP,
    })
    await service.AddFeatureChange(change, context)
    expect(tree(only().toObject())).toEqual(['region', ['gene', ['mRNA']]])
    const geneId = change.changes[0]?.addedFeature._id
    expect(only().allIds).toEqual([TOP, geneId, SECOND])
  })

  it('gets a gene when a coding sequence makes a transcript there one', async () => {
    const { only, service } = await makeService([
      stored(feature(TOP, 'region', [feature(SECOND, 'transcript')]), [
        TOP,
        SECOND,
      ]),
    ])
    await service.AddFeatureChange(
      addChange({
        addedFeature: feature(CDS, 'CDS'),
        parentFeatureId: SECOND,
      }),
      context,
    )
    expect(tree(only().toObject())).toEqual([
      'region',
      ['gene', ['transcript', ['CDS']]],
    ])
  })

  it('gets a gene when its gene is changed to another type, and undo takes it away', async () => {
    const { only, service } = await makeService([
      stored(feature(TOP, 'gene', [feature(SECOND, 'mRNA')]), [TOP, SECOND]),
    ])
    const change = typeChange(TOP, 'gene', 'region')
    await service.TypeChange(change, context)
    expect(tree(only().toObject())).toEqual(['region', ['gene', ['mRNA']]])

    await service.TypeChange(change.getInverse(), context)
    expect(tree(only().toObject())).toEqual(['gene', ['mRNA']])
    expect(only().allIds).toEqual([TOP, SECOND])
  })

  it('gets none when the parent becomes a pseudogene', async () => {
    const { only, service } = await makeService([
      stored(feature(TOP, 'gene', [feature(SECOND, 'mRNA')]), [TOP, SECOND]),
    ])
    await service.TypeChange(typeChange(TOP, 'gene', 'pseudogene'), context)
    expect(tree(only().toObject())).toEqual(['pseudogene', ['mRNA']])
  })

  it('gets a gene when it is read from a GFF3 file', async () => {
    const { only, service } = await makeService()
    // Dot notation does not reach a private method
    // eslint-disable-next-line @typescript-eslint/dot-notation
    await service['addFeatureIntoDb'](
      [
        gffLine('region', 'r1', [[gffLine('mRNA', 'm1')]]),
      ] as unknown as GFF3Feature,
      ASSEMBLY,
      new Map([['ctgA', { _id: REF_SEQ } as unknown as RefSeqDocument]]),
      context.user,
    )
    expect(tree(only().toObject())).toEqual(['region', ['gene', ['mRNA']]])
    expect(only().allIds).toHaveLength(3)
  })
})

describe('a feature read from a GFF3 file', () => {
  it('gets a gene when it is an mRNA with none', async () => {
    const { only, service } = await makeService()
    // Dot notation does not reach a private method
    // eslint-disable-next-line @typescript-eslint/dot-notation
    await service['addFeatureIntoDb'](
      [gffLine('mRNA', 'm1')],
      ASSEMBLY,
      new Map([['ctgA', { _id: REF_SEQ } as unknown as RefSeqDocument]]),
      context.user,
    )
    const gene = only()
    expect(gene.type).toBe('gene')
    expect(gene.allIds).toHaveLength(2)
    expect(gene.user).toBe(context.user)
  })
})
