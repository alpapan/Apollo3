import { readFile } from 'node:fs/promises'

import type { AnnotationFeatureSnapshot } from '@apollo-annotation/mst'
import type {
  AddFeatureChangeDetails,
  SerializedAddFeatureChange,
} from '@apollo-annotation/shared'
import { Args, Flags } from '@oclif/core'
import { ObjectId } from 'bson'

import { BaseCommand } from '../../baseCommand.js'
import { assertWithinRefSeq } from '../../utils.js'

interface BaseFeatureJSON {
  min: number
  max: number
  type: string
  children?: BaseFeatureJSON[]
  [key: string]: unknown
}

interface FeatureJSON extends BaseFeatureJSON {
  assembly?: string
  refSeq: string
}

interface RefSeqDocument {
  _id: string
  name: string
  assembly: string
  length: number
  aliases?: string[]
}

export default class Add extends BaseCommand<typeof Add> {
  static summary = 'Add one or more features to Apollo'
  static description = `A single simple feature can be added using the --min, --max, etc. flags.

To add multiple features, features with more details, or features with children, you can pass in JSON via argument or stdin or use the --feature-json-file options.
`

  static examples = [
    {
      description: 'Add a single feature by specifying its location and type',
      command:
        '<%= config.bin %> <%= command.id %> --assembly hg19 --refSeq chr3 --min 1000 --max 5000 --type remark',
    },
    {
      description: 'Add a single feature from inline JSON',
      command:
        '<%= config.bin %> <%= command.id %> "$(echo \'{"assembly":"<assemblyNameOrId>",\' \'"refSeq":"<refSeqNameOrId>",\' \'"min":1,"max":100,\' \'"type":"<featureType>"}\')"',
    },
    {
      description: 'Add multiple features from stdin JSON',
      command:
        'echo \'[{"assembly":"<assemblyNameOrId>",\' \'"refSeq":"<refSeqNameOrId>",\' \'"min":1,"max":100,\' \'"type":"<featureType>"},\' \'{"assembly":"<assemblyNameOrId>",\' \'"refSeq":"<refSeqNameOrId>",\' \'"min":101,"max":200,\' \'"type":"<featureType>"}]\' | <%= config.bin %> <%= command.id %>',
    },
    {
      description: 'Add a feature with children from stdin JSON',
      command:
        'echo \'{"assembly":"<assemblyNameOrId>",\' \'"refSeq":"<refSeqNameOrId>",\' \'"min":1,"max":100,\' \'"type":"<featureType>",\' \'"children":[{"min":1,"max":50,\' \'"type":"<featureType>"}]}\' | <%= config.bin %> <%= command.id %>',
    },
  ]

  static flags = {
    assembly: Flags.string({
      char: 'a',
      description:
        'Name or ID of target assembly. Not required if refseq is unique in the database',
    }),
    refSeq: Flags.string({
      char: 'r',
      description: 'Name or ID of target reference sequence',
      dependsOn: ['min', 'max', 'type'],
      exclusive: ['feature-json-file'],
    }),
    min: Flags.integer({
      char: 's',
      description: 'Start position in target reference sequence',
      dependsOn: ['refSeq', 'max', 'type'],
      exclusive: ['feature-json-file'],
    }),
    max: Flags.integer({
      char: 'e',
      description: 'End position in target reference sequence',
      dependsOn: ['refSeq', 'min', 'type'],
      exclusive: ['feature-json-file'],
    }),
    type: Flags.string({
      char: 't',
      description: 'Type of child feature',
      dependsOn: ['refSeq', 'min', 'max'],
      exclusive: ['feature-json-file'],
    }),
    'feature-json-file': Flags.file({
      char: 'F',
      description: 'File with JSON describing the feature(s) to add',
      exists: true,
    }),
  }

  static args = {
    'feature-json': Args.string({
      description:
        'Inline JSON describing the feature(s) to add. Can also be provided via stdin.',
    }),
  }

  public async run(): Promise<void> {
    const { args, flags } = this
    const { 'feature-json': featureJSONString } = args
    const {
      assembly,
      refSeq,
      min,
      max,
      type,
      'feature-json-file': featureJSONFile,
    } = flags
    if (featureJSONString) {
      if (
        assembly !== undefined ||
        refSeq !== undefined ||
        min !== undefined ||
        max !== undefined ||
        type !== undefined ||
        featureJSONFile !== undefined
      ) {
        this.error(
          'Cannot use the following flags when providing a feature JSON: --assembly, --refSeq, --min, --max, --type, --feature-json-file',
        )
      }
      await this.addFeatureFromJSON(featureJSONString)
      return
    }
    if (featureJSONFile) {
      const fileText = await readFile(featureJSONFile, 'utf8')
      await this.addFeatureFromJSON(fileText)
      return
    }
    if (
      refSeq === undefined ||
      min === undefined ||
      max === undefined ||
      type === undefined
    ) {
      this.error('Must provide all of: --refSeq, --min, --max, and --type')
    }
    await this.addFeatureFromFlags(refSeq, min, max, type, assembly)
  }

  async addFeatureFromJSON(featureJSONString: string) {
    let featureJSON: FeatureJSON | FeatureJSON[]
    try {
      featureJSON = parseFeatureJSON(featureJSONString)
    } catch (error) {
      this.logToStderr('Error: feature JSON is not valid')
      if (error instanceof Error || typeof error === 'string') {
        this.error(error)
      }
      throw error
    }
    if (Array.isArray(featureJSON)) {
      const firstFeature = featureJSON.at(0)
      if (!firstFeature) {
        throw new Error('Feature array is empty')
      }
      const { assembly, refSeq } = firstFeature
      if (!featureJSON.every((feature) => feature.assembly === assembly)) {
        throw new Error(
          'Cannot add features to multiple assemblies at the same time',
        )
      }
      const [assemblyId] = await this.getAssemblyAndRefSeq(refSeq, assembly)
      const changedIds: string[] = []
      const changes = await Promise.all(
        featureJSON.map(
          async (singleFeatureJSON): Promise<AddFeatureChangeDetails> => {
            const { assembly, refSeq, ...rest } = singleFeatureJSON
            const refSeqDocument = await this.getRefSeq(refSeq, assemblyId)
            return {
              addedFeature: this.makeCheckedSnapshot(
                { assembly: assemblyId, ...rest },
                refSeqDocument,
                changedIds,
              ),
            }
          },
        ),
      )
      const change: SerializedAddFeatureChange = {
        changedIds,
        typeName: 'AddFeatureChange',
        assembly: assemblyId,
        changes,
      }
      return this.submitChange(change)
    }
    const { assembly, refSeq, ...rest } = featureJSON
    const [assemblyId, refSeqDocument] = await this.getAssemblyAndRefSeq(
      refSeq,
      assembly,
    )
    const changedIds: string[] = []
    const details = {
      addedFeature: this.makeCheckedSnapshot(
        { assembly: assemblyId, ...rest },
        refSeqDocument,
        changedIds,
      ),
    }
    const change: SerializedAddFeatureChange = {
      changedIds,
      typeName: 'AddFeatureChange',
      assembly: assemblyId,
      ...details,
    }
    return this.submitChange(change)
  }

  /** A snapshot on the reference sequence, refused if it does not fit on it */
  makeCheckedSnapshot(
    details: Omit<FeatureJSON, 'refSeq'>,
    refSeqDocument: RefSeqDocument,
    ids: string[],
  ): AnnotationFeatureSnapshot {
    const feature = details as BaseFeatureJSON
    assertChildrenOnRefSeq(feature.children, refSeqDocument)
    const snapshot = this.makeFeatureSnapshot(
      { ...feature, refSeq: refSeqDocument._id },
      ids,
    )
    assertWithinRefSeq(snapshot, refSeqDocument.length)
    return snapshot
  }

  makeFeatureSnapshot(
    details: FeatureJSON,
    ids: string[],
  ): AnnotationFeatureSnapshot {
    const { children, ...rest } = details
    let childrenDetails: undefined | Record<string, AnnotationFeatureSnapshot> =
      undefined
    if (children) {
      childrenDetails = {}
      const { refSeq } = rest
      for (const child of children) {
        const childDetails = this.makeFeatureSnapshot({ ...child, refSeq }, ids)
        childrenDetails[childDetails._id] = childDetails
      }
    }
    const _id = new ObjectId().toHexString()
    ids.push(_id)
    return {
      _id,
      ...rest,
      ...(childrenDetails ? { children: childrenDetails } : {}),
    }
  }

  async addFeatureFromFlags(
    refSeqNameOrId: string,
    min: number,
    max: number,
    type: string,
    assemblyNameOrId?: string,
  ) {
    const [assemblyId, refSeqDocument] = await this.getAssemblyAndRefSeq(
      refSeqNameOrId,
      assemblyNameOrId,
    )
    const changedIds: string[] = []
    const details = {
      addedFeature: this.makeCheckedSnapshot(
        { min: min - 1, max, type },
        refSeqDocument,
        changedIds,
      ),
    }
    const change: SerializedAddFeatureChange = {
      changedIds,
      typeName: 'AddFeatureChange',
      assembly: assemblyId,
      ...details,
    }
    return this.submitChange(change)
  }

  async getAssemblyAndRefSeq(
    refSeqNameOrId: string,
    assemblyNameOrId?: string,
  ): Promise<[string, RefSeqDocument]> {
    let assemblyId: string | undefined
    if (assemblyNameOrId) {
      if (ObjectId.isValid(assemblyNameOrId)) {
        assemblyId = assemblyNameOrId
      } else {
        const assemblyDocument = await this.getAssembly(assemblyNameOrId)
        assemblyId = assemblyDocument._id
      }
    } else if (!ObjectId.isValid(refSeqNameOrId)) {
      this.error(
        `If provided refSeq (${refSeqNameOrId}) is not an ID, assembly must also be provided`,
      )
    }
    const refSeqDocument = await this.getRefSeq(refSeqNameOrId, assemblyId)
    return [assemblyId ?? refSeqDocument.assembly, refSeqDocument]
  }

  async getRefSeq(
    refSeqNameOrId: string,
    assemblyId?: string,
  ): Promise<RefSeqDocument> {
    if (ObjectId.isValid(refSeqNameOrId)) {
      const refSeq = (await this.get(
        `refSeqs/${refSeqNameOrId}`,
      )) as RefSeqDocument
      if (assemblyId && refSeq.assembly !== assemblyId) {
        throw new Error(
          `Reference sequence "${refSeqNameOrId}" is not in assembly "${assemblyId}"`,
        )
      }
      return refSeq
    }
    let endpoint = 'refSeqs'
    if (assemblyId) {
      const searchParams = new URLSearchParams({ assembly: assemblyId })
      endpoint = `${endpoint}?${searchParams.toString()}`
    }
    const refSeqs = (await this.get(endpoint)) as RefSeqDocument[]
    for (const refSeq of refSeqs) {
      if (
        refSeq.name === refSeqNameOrId ||
        refSeq.aliases?.includes(refSeqNameOrId)
      ) {
        return refSeq
      }
    }
    throw new Error(`Could not find refSeq: "${refSeqNameOrId}"`)
  }

  async submitChange(change: SerializedAddFeatureChange) {
    const result = await this.post('changes', JSON.stringify(change))
    this.log(JSON.stringify(result))
  }
}

/**
 * A child lies on its parent's reference sequence, so it may name no other. It
 * may name that one by ID, name or alias.
 */
function assertChildrenOnRefSeq(
  children: BaseFeatureJSON[] | undefined,
  refSeqDocument: RefSeqDocument,
) {
  const { _id, name, aliases = [] } = refSeqDocument
  for (const child of children ?? []) {
    const { refSeq } = child
    if (
      refSeq !== undefined &&
      ![_id, name, ...aliases].includes(refSeq as string)
    ) {
      throw new Error(
        `A child feature names reference sequence ${JSON.stringify(refSeq)}, but its parent is on "${name}"`,
      )
    }
    assertChildrenOnRefSeq(child.children, refSeqDocument)
  }
}

function parseFeatureJSON(
  featureJSONString: string,
): FeatureJSON | FeatureJSON[] {
  const featureJSON: unknown = JSON.parse(featureJSONString)
  if (Array.isArray(featureJSON)) {
    return featureJSON.map((feature) => {
      assertFeatureIsValid(feature, true)
      return feature
    })
  }
  assertFeatureIsValid(featureJSON, true)
  return featureJSON
}

function assertFeatureIsValid(
  feature: unknown,
  topLevel = false,
): asserts feature is FeatureJSON {
  if (
    typeof feature !== 'object' ||
    feature === null ||
    Array.isArray(feature)
  ) {
    throw new TypeError(
      `Feature is not a key-value record: '${JSON.stringify(feature)}'`,
    )
  }
  for (const attribute of ['min', 'max', 'type']) {
    if (!(attribute in feature)) {
      throw new Error(
        `Feature does not contain "${attribute}": '${JSON.stringify(feature)}'`,
      )
    }
  }
  if (topLevel && !('refSeq' in feature)) {
    throw new Error(
      `Top-level feature does not contain "refSeq": '${JSON.stringify(feature)}'`,
    )
  }
  if ('children' in feature) {
    const { children } = feature
    if (!Array.isArray(children)) {
      throw new TypeError(
        `"children" is not an array of features '${JSON.stringify(feature)}'`,
      )
    }
    for (const child of children) {
      assertFeatureIsValid(child)
    }
  }
}
