import {
  type ChangeOptions,
  FeatureChange,
  type SerializedFeatureChange,
} from '@apollo-annotation/common'

import type { GeneAt } from '../loneMrna.js'

interface SerializedTypeChangeBase extends SerializedFeatureChange {
  typeName: 'TypeChange'
}

interface TypeChangeDetails {
  featureId: string
  oldType: string
  newType: string
  genes?: GeneAt[] // Genes to make above the mRNAs the change leaves with none
  removeGenes?: GeneAt[] // Genes to take away again
}

interface SerializedTypeChangeSingle
  extends SerializedTypeChangeBase,
    TypeChangeDetails {}

interface SerializedTypeChangeMultiple extends SerializedTypeChangeBase {
  changes: TypeChangeDetails[]
}

export type SerializedTypeChange =
  | SerializedTypeChangeSingle
  | SerializedTypeChangeMultiple

export class TypeChange extends FeatureChange {
  typeName = 'TypeChange' as const
  changes: TypeChangeDetails[]

  constructor(json: SerializedTypeChange, options?: ChangeOptions) {
    super(json, options)
    this.changes = 'changes' in json ? json.changes : [json]
  }

  toJSON(): SerializedTypeChange {
    const { assembly, changedIds, changes, typeName } = this
    if (changes.length === 1) {
      const [{ featureId, genes, newType, oldType, removeGenes }] = changes
      return {
        typeName,
        changedIds,
        assembly,
        featureId,
        oldType,
        newType,
        genes,
        removeGenes,
      }
    }
    return { typeName, changedIds, assembly, changes }
  }

  getInverse() {
    const { assembly, changedIds, changes, logger, typeName } = this
    const inverseChangedIds = [...changedIds].reverse()
    const inverseChanges = [...changes].reverse().map((endChange) => ({
      featureId: endChange.featureId,
      oldType: endChange.newType,
      newType: endChange.oldType,
      genes: endChange.removeGenes,
      removeGenes: endChange.genes,
    }))
    return new TypeChange(
      {
        changedIds: inverseChangedIds,
        typeName,
        changes: inverseChanges,
        assembly,
      },
      { logger },
    )
  }
}

export function isTypeChangeByName(change: unknown): change is TypeChange {
  return (change as { typeName: string }).typeName === 'TypeChange'
}
