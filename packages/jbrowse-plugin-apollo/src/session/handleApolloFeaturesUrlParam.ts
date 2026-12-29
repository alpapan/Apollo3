import type { AnnotationFeatureSnapshot } from '@apollo-annotation/mst'
import {
  AddFeatureChange,
  type TypedFeature,
  isLoneMrna,
  needsGene,
} from '@apollo-annotation/shared'
import type { Assembly } from '@jbrowse/core/assemblyManager/assembly'
import type { AbstractSessionModel } from '@jbrowse/core/util'
import equal from 'fast-deep-equal/es6'

import { LocalDriver } from '../BackendDrivers'
import { openDb } from '../BackendDrivers/LocalDriver/db'
import { DuplicateFeatureDialog } from '../components/DuplicateFeatureDialog'

import type { ClientDataStoreModel } from './ClientDataStore'

export function toUrlSafeBase64(base64: string) {
  return base64
    .replaceAll('+', '-') // Replace + with -
    .replaceAll('/', '_') // Replace / with _
    .replace(/=+$/, '') // Remove padding characters
}

export function fromUrlSafeBase64(urlSafeBase64: string) {
  let base64 = urlSafeBase64.replaceAll('-', '+').replaceAll('_', '/')
  const pad = base64.length % 4
  if (pad) {
    base64 += '='.repeat(4 - pad)
  }
  return base64
}

export async function compress(data: unknown) {
  const json = JSON.stringify(data)
  const bytes = new TextEncoder().encode(json)
  const stream = new Blob([bytes]).stream()
  const compressionStream = new CompressionStream('gzip')
  const compressedStream = stream.pipeThrough(compressionStream)
  const response = new Response(compressedStream)
  const compressed = await response.arrayBuffer()
  // eslint-disable-next-line unicorn/prefer-code-point
  return btoa(String.fromCharCode(...new Uint8Array(compressed)))
}

// Base64 decode + decompress
export async function decompress(encoded: string): Promise<unknown> {
  const binaryString = atob(encoded)
  // eslint-disable-next-line unicorn/prefer-code-point
  const bytes = Uint8Array.from(binaryString, (char) => char.charCodeAt(0))
  const stream = new Blob([bytes]).stream()
  const decompressionStream = new DecompressionStream('gzip')
  const decompressedStream = stream.pipeThrough(decompressionStream)
  const response = new Response(decompressedStream)
  const decompressed = await response.arrayBuffer()
  return JSON.parse(new TextDecoder().decode(decompressed))
}

/**
 * The feature from the URL as it is stored once opened: each mRNA in it that has
 * no gene is beneath the gene saved with it. `candidates` are the stored
 * features at the feature's place.
 */
function withStoredGenes(
  feature: AnnotationFeatureSnapshot,
  candidates: AnnotationFeatureSnapshot[],
  parent?: TypedFeature,
): AnnotationFeatureSnapshot {
  const gene = needsGene(feature, parent)
    ? candidates.find((candidate) => candidate.children?.[feature._id])
    : undefined
  const same = gene
    ? gene.children?.[feature._id]
    : candidates.find((candidate) => candidate._id === feature._id)
  const result = feature.children
    ? {
        ...feature,
        children: Object.fromEntries(
          Object.values(feature.children).map((child) => {
            const next = withStoredGenes(
              child,
              Object.values(same?.children ?? {}),
              feature,
            )
            return [next._id, next]
          }),
        ),
      }
    : feature
  return gene
    ? {
        ...gene,
        min: Math.min(gene.min, result.min),
        max: Math.max(gene.max, result.max),
        children: { ...gene.children, [result._id]: result },
      }
    : result
}

export async function handleApolloFeaturesUrlParam(
  encodedFeatures: string,
  apolloDataStore: ClientDataStoreModel,
  assemblyManager: AbstractSessionModel['assemblyManager'],
  session: AbstractSessionModel,
): Promise<void> {
  const base64 = fromUrlSafeBase64(encodedFeatures)
  const decompressed = await decompress(base64)
  const featuresData = decompressed as Record<
    string,
    AnnotationFeatureSnapshot[]
  >
  for (const [assemblyName, featureSnapshots] of Object.entries(featuresData)) {
    const backendDriver = apolloDataStore.getBackendDriver(assemblyName)
    if (!(backendDriver instanceof LocalDriver)) {
      continue
    }
    const assembly = (await assemblyManager.waitForAssembly(assemblyName)) as
      | Assembly
      | undefined
    if (!assembly) {
      throw new Error(`Assembly not found: "${assemblyName}"`)
    }
    const { regions } = assembly
    if (!regions) {
      throw new Error(`Assembly not found: "${assemblyName}"`)
    }
    const refNames = regions.map((r) => r.refName)
    const db = await openDb(assemblyName, refNames)
    for (const urlSnapshot of featureSnapshots) {
      const storeName = `features-${urlSnapshot.refSeq}`
      let existing = (await db.get(storeName, urlSnapshot._id)) as
        | AnnotationFeatureSnapshot
        | undefined
      if (!existing && isLoneMrna(urlSnapshot)) {
        // An mRNA opened before is stored beneath the gene made with it
        const saved = (await db.getAll(
          storeName,
        )) as AnnotationFeatureSnapshot[]
        existing = saved.find((stored) => stored.children?.[urlSnapshot._id])
      }
      if (existing === undefined) {
        const change = new AddFeatureChange({
          typeName: 'AddFeatureChange',
          assembly: assemblyName,
          changedIds: [urlSnapshot._id],
          addedFeature: urlSnapshot,
        })
        await apolloDataStore.changeManager.submit(change)
      } else {
        // get rid of undefined values in JSON
        // eslint-disable-next-line unicorn/prefer-structured-clone
        const existingFeature = JSON.parse(
          JSON.stringify(existing),
        ) as AnnotationFeatureSnapshot
        const featureSnapshot = withStoredGenes(urlSnapshot, [existingFeature])
        if (!equal(featureSnapshot, existingFeature)) {
          await new Promise<void>((resolve) => {
            session.queueDialog((doneCallback) => [
              DuplicateFeatureDialog,
              {
                featureSnapshot,
                existingFeature,
                assemblyName,
                changeManager: apolloDataStore.changeManager,
                handleClose: () => {
                  doneCallback()
                  resolve()
                },
              },
            ])
          })
        }
      }
    }
  }
}
