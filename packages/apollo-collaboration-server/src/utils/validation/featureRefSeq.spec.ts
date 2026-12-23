import type { AnnotationFeatureSnapshot } from '@apollo-annotation/mst'
import {
  Assembly,
  Change,
  Check,
  CheckResult,
  Feature,
  FeatureSchema,
  File,
  JBrowseConfig,
  RefSeq,
  RefSeqChunk,
  User,
} from '@apollo-annotation/schemas'
import {
  AddFeatureChange,
  MergeTranscriptsChange,
  SplitExonChange,
  UndoMergeExonsChange,
  UndoMergeTranscriptsChange,
  UndoSplitExonChange,
} from '@apollo-annotation/shared'
import { describe, expect, it } from '@jest/globals'
import { getModelToken } from '@nestjs/mongoose'
import { Test } from '@nestjs/testing'
import { type ClientSession, Types, model } from 'mongoose'

import { ChangeHandlersService } from '../../changes/changeHandlers.service.js'
import { CountersService } from '../../counters/counters.service.js'
import { FilesService } from '../../files/files.service.js'
import { MessagesGateway } from '../../messages/messages.gateway.js'
import { PluginsService } from '../../plugins/plugins.service.js'

const FeatureModel = model('FeatureRefSeqSpec', FeatureSchema)

const HERE = new Types.ObjectId().toHexString()
const ELSEWHERE = new Types.ObjectId().toHexString()
const ASSEMBLY = 'assembly-1'
const [GENE, MRNA, MRNA_2, EXON, NEW_A, NEW_B, NEW_C] = Array.from(
  { length: 7 },
  () => new Types.ObjectId().toHexString(),
) as [string, string, string, string, string, string, string]

function snapshot(
  _id: string,
  type: string,
  refSeq: string,
  children?: AnnotationFeatureSnapshot[],
  min = 10,
  max = 20,
): AnnotationFeatureSnapshot {
  return {
    _id,
    type,
    refSeq,
    min,
    max,
    ...(children && {
      children: Object.fromEntries(children.map((c) => [c._id, c])),
    }),
  }
}

/** The stored gene with two mRNAs, one holding an exon, all on HERE */
function storedGene() {
  return new FeatureModel({
    ...snapshot(GENE, 'gene', HERE, [
      snapshot(MRNA, 'mRNA', HERE, [snapshot(EXON, 'exon', HERE)]),
      snapshot(MRNA_2, 'mRNA', HERE),
    ]),
    allIds: [GENE, MRNA, MRNA_2, EXON],
  })
}

/** A query that answers `value`, whatever the session */
function found(value: unknown) {
  return { session: () => ({ exec: async () => value }) }
}

/**
 * The handlers over Mongoose models standing in for the database. Saving and
 * creating run the feature schema's own validation.
 */
async function makeService() {
  const stored = storedGene()
  stored.save = async () => {
    await stored.validate()
    return stored
  }
  const featureModel = {
    findOne: () => found(stored),
    create: async ([data]: [object]) => {
      const created = new FeatureModel(data)
      await created.validate()
      return [created]
    },
  }
  const module = await Test.createTestingModule({
    providers: [
      ChangeHandlersService,
      { provide: getModelToken(Feature.name), useValue: featureModel },
      {
        provide: getModelToken(Assembly.name),
        useValue: { findById: () => found({}) },
      },
      {
        provide: getModelToken(RefSeq.name),
        useValue: { findById: () => found({}) },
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
  return module.get<ChangeHandlersService>(ChangeHandlersService)
}

const context = { session: {} as ClientSession, user: 'tester' }
const base = { assembly: ASSEMBLY, changedIds: [GENE] }

type Submit = (
  service: ChangeHandlersService,
  refSeq: string,
) => Promise<unknown>

/** Each change puts one new feature, on `refSeq`, below a feature on HERE */
const changesAddingAChild: Record<string, Submit> = {
  'AddFeatureChange of a new top-level feature': (service, refSeq) =>
    service.AddFeatureChange(
      new AddFeatureChange({
        ...base,
        typeName: 'AddFeatureChange',
        addedFeature: snapshot(NEW_A, 'gene', HERE, [
          snapshot(NEW_B, 'mRNA', HERE, [snapshot(NEW_C, 'exon', refSeq)]),
        ]),
      }),
      context,
    ),
  'AddFeatureChange under a parent': (service, refSeq) =>
    service.AddFeatureChange(
      new AddFeatureChange({
        ...base,
        typeName: 'AddFeatureChange',
        addedFeature: snapshot(NEW_A, 'exon', refSeq),
        parentFeatureId: MRNA,
      }),
      context,
    ),
  SplitExonChange: (service, refSeq) =>
    service.SplitExonChange(
      new SplitExonChange({
        ...base,
        typeName: 'SplitExonChange',
        exonToBeSplit: {
          ...snapshot(EXON, 'exon', refSeq),
          attributes: {},
        },
        parentFeatureId: MRNA,
        upstreamCut: 14,
        downstreamCut: 16,
        leftExonId: NEW_A,
        rightExonId: NEW_B,
      }),
      context,
    ),
  UndoMergeExonsChange: (service, refSeq) =>
    service.UndoMergeExonsChange(
      new UndoMergeExonsChange({
        ...base,
        typeName: 'UndoMergeExonsChange',
        exonsToRestore: [
          snapshot(EXON, 'exon', HERE),
          snapshot(NEW_A, 'exon', refSeq),
        ],
        parentFeatureId: MRNA,
      }),
      context,
    ),
  UndoMergeTranscriptsChange: (service, refSeq) =>
    service.UndoMergeTranscriptsChange(
      new UndoMergeTranscriptsChange({
        ...base,
        typeName: 'UndoMergeTranscriptsChange',
        transcriptsToRestore: [
          snapshot(MRNA, 'mRNA', HERE),
          snapshot(NEW_A, 'mRNA', refSeq),
        ],
        parentFeatureId: GENE,
      }),
      context,
    ),
  UndoSplitExonChange: (service, refSeq) =>
    service.UndoSplitExonChange(
      new UndoSplitExonChange({
        ...base,
        typeName: 'UndoSplitExonChange',
        exonToRestore: snapshot(NEW_A, 'exon', refSeq),
        parentFeatureId: MRNA,
        idsToDelete: [EXON],
        upstreamCut: 14,
        downstreamCut: 16,
        leftExonId: EXON,
        rightExonId: NEW_B,
      }),
      context,
    ),
  MergeTranscriptsChange: (service, refSeq) =>
    service.MergeTranscriptsChange(
      new MergeTranscriptsChange({
        ...base,
        typeName: 'MergeTranscriptsChange',
        firstTranscript: snapshot(MRNA, 'mRNA', HERE),
        secondTranscript: snapshot(
          MRNA_2,
          'mRNA',
          HERE,
          [snapshot(NEW_A, 'exon', refSeq, undefined, 30, 40)],
          30,
          40,
        ),
        parentFeatureId: GENE,
      }),
      context,
    ),
}

describe('a child feature is on the reference sequence of its parent', () => {
  it('checks every change that adds a feature below another', () => {
    expect(Object.keys(changesAddingAChild).sort()).toEqual([
      'AddFeatureChange of a new top-level feature',
      'AddFeatureChange under a parent',
      'MergeTranscriptsChange',
      'SplitExonChange',
      'UndoMergeExonsChange',
      'UndoMergeTranscriptsChange',
      'UndoSplitExonChange',
    ])
  })

  it.each(Object.entries(changesAddingAChild))(
    '%s is refused for another reference sequence',
    async (_name, submit) => {
      await expect(submit(await makeService(), ELSEWHERE)).rejects.toThrow(
        'different reference sequence',
      )
    },
  )

  it.each(Object.entries(changesAddingAChild))(
    '%s is accepted on the same reference sequence',
    async (_name, submit) => {
      await expect(submit(await makeService(), HERE)).resolves.toBeUndefined()
    },
  )
})
