import type {
  AnnotationFeature,
  AnnotationFeatureSnapshot,
} from '@apollo-annotation/mst'
import {
  applyGenes,
  geneMoves,
  genesFor,
  giveGenes,
  isAddFeatureChange,
  isDeleteFeatureChange,
  isTypeChangeByName,
  withGenes,
  withType,
} from '@apollo-annotation/shared'
import { getSession } from '@jbrowse/core/util'
import { getSnapshot } from '@jbrowse/mobx-state-tree'

import type { ClientDataStoreModel } from './ClientDataStore'

import type { ApolloSessionModel } from '.'

/** The snapshot of the top-level feature that holds a feature. */
function topSnapshot(
  dataStore: ClientDataStoreModel,
  featureId: string,
): AnnotationFeatureSnapshot | undefined {
  let feature: AnnotationFeature | undefined = dataStore.getFeature(featureId)
  while (feature?.parent) {
    feature = feature.parent
  }
  return feature && getSnapshot<AnnotationFeatureSnapshot>(feature)
}

/**
 * Completes a change a person is about to make, so that it leaves no mRNA
 * without a gene. Never called for a change the server sent.
 */
export function giveGenesBeforeSubmit(
  dataStore: ClientDataStoreModel,
  change: unknown,
): void {
  if (isTypeChangeByName(change)) {
    for (const details of change.changes) {
      const before = topSnapshot(dataStore, details.featureId)
      if (before) {
        const after = withType(before, details.featureId, details.newType)
        details.genes = genesFor(before, after, details.genes)
      }
    }
    return
  }
  if (isAddFeatureChange(change)) {
    giveGenes(change)
    for (const details of change.changes) {
      const { parentFeatureId } = details
      const parent = parentFeatureId
        ? dataStore.getFeature(parentFeatureId)
        : undefined
      const before = parent && topSnapshot(dataStore, parent._id)
      if (!parent || !before) {
        continue
      }
      details.addedFeature = withGenes(details.addedFeature, parent)
      const add = (
        feature: AnnotationFeatureSnapshot,
      ): AnnotationFeatureSnapshot => ({
        ...feature,
        children: Object.fromEntries(
          Object.entries({
            ...feature.children,
            ...(feature._id === parentFeatureId && {
              [details.addedFeature._id]: details.addedFeature,
            }),
          }).map(([key, child]) => [key, add(child)]),
        ),
      })
      details.genes = genesFor(before, add(before), details.genes)
    }
    return
  }
  if (isDeleteFeatureChange(change)) {
    // A feature deleted while it had no gene can have come back beneath one;
    // the gene goes with it unless it holds something else.
    for (const details of change.changes) {
      const { deletedFeature, parentFeatureId } = details
      const holder = dataStore.getFeature(deletedFeature._id)?.parent
      if (!holder || holder._id === parentFeatureId) {
        continue
      }
      if (holder.children?.size === 1) {
        details.deletedFeature = getSnapshot<AnnotationFeatureSnapshot>(holder)
        details.parentFeatureId = holder.parent?._id
      } else {
        details.parentFeatureId = holder._id
      }
      change.changedIds = [holder._id, ...change.changedIds]
    }
  }
}

/** Carries out, in the browser's store, the gene moves a change states. */
export function applyGeneMoves(
  dataStore: ClientDataStoreModel,
  change: { assembly: string },
): void {
  for (const { anchorId, genes, removeGenes } of geneMoves(change)) {
    const before = topSnapshot(dataStore, anchorId)
    if (!before) {
      continue
    }
    const after = applyGenes(before, genes, removeGenes)
    if (after === before) {
      continue
    }
    const session = getSession(dataStore) as unknown as ApolloSessionModel
    const selectedId = session.apolloSelectedFeature?._id
    dataStore.deleteFeature(before._id)
    dataStore.addFeature(change.assembly, after)
    if (selectedId && !session.apolloSelectedFeature) {
      session.apolloSetSelectedFeature(dataStore.getFeature(selectedId))
    }
  }
}
