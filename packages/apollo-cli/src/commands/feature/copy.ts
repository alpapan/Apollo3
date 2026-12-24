import type { AnnotationFeatureSnapshot } from '@apollo-annotation/mst'
import type { SerializedAddFeatureChange } from '@apollo-annotation/shared'
import { Flags } from '@oclif/core'
import { ObjectId } from 'bson'

import { BaseCommand } from '../../baseCommand.js'
import { assertWithinRefSeq } from '../../utils.js'

export default class Copy extends BaseCommand<typeof Copy> {
  static summary = 'Copy a feature to another location'
  static description =
    'The feature may be copied to the same or to a different assembly. \
The destination reference sequence may be selected by name only if unique in \
the database or by name and assembly or by identifier.'

  static examples = [
    {
      description: 'Copy this feature ID to chr1:100 in assembly hg38:',
      command:
        '<%= config.bin %> <%= command.id %> -i 6605826fbd0eee691f83e73f -r chr1 -s 100 -a hg38',
    },
  ]

  static flags = {
    'feature-id': Flags.string({
      char: 'i',
      default: '-',
      description: 'Feature ID to copy; use - to read it from stdin',
    }),
    refseq: Flags.string({
      char: 'r',
      description: 'Name or ID of target reference sequence',
      required: true,
    }),
    start: Flags.integer({
      char: 's',
      description: 'Start position in target reference sequence',
      required: true,
    }),
    assembly: Flags.string({
      char: 'a',
      description:
        'Name or ID of target assembly. Not required if refseq is unique in the database',
      required: false,
    }),
  }

  public async run(): Promise<void> {
    const { flags } = await this.parse(Copy)

    if (flags.start <= 0) {
      this.error('Start coordinate must be greater than 0')
    }

    const feature = await this.getFeatureById(flags['feature-id'])

    const refseqIds = await this.getRefseqId(flags.refseq, flags.assembly)
    if (refseqIds.length === 0) {
      this.error('No reference sequence found')
    }
    const [refseq] = refseqIds
    const { assembly, length } = (await this.get(`refSeqs/${refseq}`)) as {
      assembly: string
      length: number
    }

    await this.copyFeature(feature, refseq, flags.start, assembly, length)
  }

  private async copyFeature(
    feature: AnnotationFeatureSnapshot,
    refseq: string,
    start: number,
    assembly: string,
    refseqLength: number,
  ): Promise<void> {
    const allIds: string[] = []
    const addedFeature = moveFeature(
      feature,
      refseq,
      start - 1 - feature.min,
      allIds,
    )
    assertWithinRefSeq(addedFeature, refseqLength)
    // The source's parent does not contain the copy
    const attributes = { ...addedFeature.attributes }
    delete attributes.Parent

    const change: SerializedAddFeatureChange = {
      typeName: 'AddFeatureChange',
      changedIds: [addedFeature._id],
      assembly,
      addedFeature: { ...addedFeature, attributes },
      copyFeature: true,
      allIds,
    }
    await this.post('changes', JSON.stringify(change))
  }
}

/**
 * Copy of a feature and its descendants on another reference sequence, shifted
 * by offset. Every copy gets a new ID, which is appended to ids.
 */
function moveFeature(
  feature: AnnotationFeatureSnapshot,
  refSeq: string,
  offset: number,
  ids: string[],
): AnnotationFeatureSnapshot {
  const _id = new ObjectId().toHexString()
  ids.push(_id)
  let children: Record<string, AnnotationFeatureSnapshot> | undefined
  if (feature.children) {
    children = {}
    for (const child of Object.values(feature.children)) {
      const copy = moveFeature(child, refSeq, offset, ids)
      children[copy._id] = copy
    }
  }
  return {
    _id,
    refSeq,
    type: feature.type,
    min: feature.min + offset,
    max: feature.max + offset,
    strand: feature.strand,
    attributes: feature.attributes,
    children,
  }
}
