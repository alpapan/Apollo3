import type {
  AnnotationFeatureSnapshot,
  ReadonlyFeatureMap,
} from '@apollo-annotation/mst'
import ObjectID from 'bson-objectid'

import {
  type AddFeatureChange,
  isAddFeatureChange,
  isDeleteFeatureChange,
} from './Changes/AddAndDeleteFeatureChanges.js'
import { isTypeChangeByName } from './Changes/TypeChange.js'

/** `mRNA` and every Sequence Ontology term beneath it. */
export const MRNA_TYPES: ReadonlySet<string> = new Set([
  'mRNA',
  'NSD_transcript',
  'capped_mRNA',
  'circular_mRNA',
  'consensus_mRNA',
  'dicistronic_mRNA',
  'edited_mRNA',
  'exemplar_mRNA',
  'mRNA_recoded_by_codon_redefinition',
  'mRNA_recoded_by_translational_bypass',
  'mRNA_with_frameshift',
  'mRNA_with_minus_1_frameshift',
  'mRNA_with_minus_2_frameshift',
  'mRNA_with_plus_1_frameshift',
  'mRNA_with_plus_2_frameshift',
  'monocistronic_mRNA',
  'polyadenylated_mRNA',
  'polycistronic_mRNA',
  'recoded_mRNA',
  'trans_spliced_mRNA',
])

/** `gene` and every Sequence Ontology term beneath it, earlier names included. */
export const GENE_TYPES: ReadonlySet<string> = new Set([
  'C-D_H_ACA_box_scaRNA_gene',
  'C_D_box_scaRNA_gene',
  'C_D_box_snoRNA_gene',
  'H_ACA_box_scaRNA_gene',
  'H_ACA_box_snoRNA_gene',
  'IG_C_gene',
  'IG_D_gene',
  'IG_J_gene',
  'IG_V_gene',
  'RNA_7SK_gene',
  'RNase_MRP_RNA_gene',
  'RNase_P_RNA_gene',
  'SRP_RNA_gene',
  'TR_C_Gene',
  'TR_D_Gene',
  'TR_J_Gene',
  'TR_V_Gene',
  'T_cell_receptor_gene',
  'U14_snoRNA_gene',
  'U3_snoRNA_gene',
  'Y_RNA_gene',
  'allelically_excluded_gene',
  'antisense_lncRNA_gene',
  'apicoplast_gene',
  'bidirectional_promoter_lncRNA_gene',
  'candidate_gene',
  'chromoplast_gene',
  'cryptic_gene',
  'cryptogene',
  'ct_gene',
  'cyanelle_gene',
  'cytosolic_LSU_rRNA_gene',
  'cytosolic_SSU_rRNA_gene',
  'cytosolic_rRNA_16S_gene',
  'cytosolic_rRNA_18S_gene',
  'cytosolic_rRNA_23S_gene',
  'cytosolic_rRNA_25S_gene',
  'cytosolic_rRNA_28S_gene',
  'cytosolic_rRNA_2S_gene',
  'cytosolic_rRNA_5S_gene',
  'cytosolic_rRNA_5_8S_gene',
  'cytosolic_rRNA_gene',
  'endogenous_retroviral_gene',
  'engineered_foreign_gene',
  'engineered_foreign_transposable_element_gene',
  'engineered_fusion_gene',
  'engineered_gene',
  'enzymatic_RNA_gene',
  'epigenetically_modified_gene',
  'floxed_gene',
  'foreign_gene',
  'functional_candidate_gene',
  'fusion_gene',
  'gRNA_gene',
  'gene',
  'gene_cassette',
  'gene_rearranged_at_DNA_level',
  'gene_silenced_by_DNA_methylation',
  'gene_silenced_by_DNA_modification',
  'gene_silenced_by_RNA_interference',
  'gene_silenced_by_histone_deacetylation',
  'gene_silenced_by_histone_methylation',
  'gene_silenced_by_histone_modification',
  'gene_with_dicistronic_mRNA',
  'gene_with_dicistronic_primary_transcript',
  'gene_with_dicistronic_transcript',
  'gene_with_edited_transcript',
  'gene_with_mRNA_recoded_by_translational_bypass',
  'gene_with_mRNA_with_frameshift',
  'gene_with_non_canonical_start_codon',
  'gene_with_polyadenylated_mRNA',
  'gene_with_polycistronic_transcript',
  'gene_with_recoded_mRNA',
  'gene_with_start_codon_CUG',
  'gene_with_stop_codon_read_through',
  'gene_with_stop_codon_redefined_as_pyrrolysine',
  'gene_with_stop_codon_redefined_as_selenocysteine',
  'gene_with_trans_spliced_transcript',
  'gene_with_transcript_with_translational_frameshift',
  'hpRNA_gene',
  'immunoglobulin_gene',
  'kinetoplast_gene',
  'leucoplast_gene',
  'lincRNA_gene',
  'lncRNA_gene',
  'maternally_imprinted_gene',
  'maxicircle_gene',
  'methylation_guide_snoRNA_gene',
  'miRNA_gene',
  'minicircle_gene',
  'mt_LSU_rRNA_gene',
  'mt_SSU_rRNA_gene',
  'mt_gene',
  'mt_rRNA_gene',
  'ncRNA_gene',
  'negatively_autoregulated_gene',
  'nuclear_gene',
  'nucleomorph_gene',
  'paternally_imprinted_gene',
  'piRNA_gene',
  'plasmid_gene',
  'plastid_LSU_rRNA_gene',
  'plastid_SSU_rRNA_gene',
  'plastid_gene',
  'plastid_rRNA_gene',
  'positional_candidate_gene',
  'positively_autoregulated_gene',
  'post_translationally_regulated_gene',
  'predicted_gene',
  'proplastid_gene',
  'protein_coding_gene',
  'proviral_gene',
  'pseudouridylation_guide_snoRNA_gene',
  'rRNA_gene',
  'recombinationally_inverted_gene',
  'recombinationally_rearranged_gene',
  'recombinationally_rearranged_vertebrate_immune_system_gene',
  'rescue_gene',
  'retrogene',
  'ribozyme_gene',
  'sbRNA_gene',
  'scRNA_gene',
  'scaRNA_gene',
  'sense_intronic_lncRNA_gene',
  'sense_intronic_ncRNA_gene',
  'sense_overlap_lncRNA_gene',
  'sense_overlap_ncRNA_gene',
  'silenced_gene',
  'snRNA_gene',
  'sncRNA_gene',
  'snoRNA_gene',
  'tRNA_gene',
  'telomerase_RNA_gene',
  'tmRNA_gene',
  'transgene',
  'translationally_regulated_gene',
  'transposable_element_gene',
  'vault_RNA_gene',
  'vertebrate_immune_system_gene',
  'wild_type_rescue_gene',
])

/** `pseudogene` and every Sequence Ontology term beneath it. */
export const PSEUDOGENE_TYPES: ReadonlySet<string> = new Set([
  'IG_C_pseudogene',
  'IG_J_pseudogene',
  'IG_V_pseudogene',
  'TR_J_pseudogene',
  'TR_V_pseudogene',
  'T_cell_receptor_pseudogene',
  'allelic_pseudogene',
  'cassette_pseudogene',
  'duplicated_pseudogene',
  'immunoglobulin_pseudogene',
  'non_processed_pseudogene',
  'nuclear_mt_pseudogene',
  'polymorphic_pseudogene',
  'polymorphic_pseudogene_with_retained_intron',
  'processed_pseudogene',
  'pseudogene',
  'pseudogene_by_unequal_crossing_over',
  'transcribed_processed_pseudogene',
  'transcribed_unitary_pseudogene',
  'transcribed_unprocessed_pseudogene',
  'translated_processed_pseudogene',
  'translated_unprocessed_pseudogene',
  'transposable_element_pseudogene',
  'unitary_pseudogene',
  'vertebrate_immune_system_pseudogene',
])

const UNTYPED_TRANSCRIPTS: ReadonlySet<string> = new Set([
  'transcript',
  'primary_transcript',
])

export interface TypedFeature {
  type: string
  children?:
    | ReadonlyMap<string, TypedFeature>
    | ReadonlyFeatureMap<TypedFeature>
    | Readonly<Record<string, TypedFeature>>
}

/** A gene to make above an mRNA, or to take away from above it. */
export interface GeneAt {
  geneId: string
  mrnaId: string
}

/**
 * Whether a feature is an mRNA. A transcript of no stated type is one when it
 * has a coding sequence.
 */
export function isLoneMrna({ children, type }: TypedFeature): boolean {
  if (MRNA_TYPES.has(type)) {
    return true
  }
  if (!UNTYPED_TRANSCRIPTS.has(type) || !children) {
    return false
  }
  const parts: TypedFeature[] =
    children instanceof Map
      ? [...(children as ReadonlyMap<string, TypedFeature>).values()]
      : Object.values(children as Record<string, TypedFeature>)
  return parts.some((part) => part.type === 'CDS')
}

/**
 * Whether a feature is an mRNA with no gene. The transcripts of a pseudogene
 * are listed on it, so none is made beneath one.
 */
export function needsGene(
  feature: TypedFeature,
  parent?: TypedFeature,
): boolean {
  if (
    parent &&
    (GENE_TYPES.has(parent.type) || PSEUDOGENE_TYPES.has(parent.type))
  ) {
    return false
  }
  return isLoneMrna(feature)
}

export function geneAbove(
  mrna: AnnotationFeatureSnapshot,
  geneId: string,
): AnnotationFeatureSnapshot {
  const { _id, max, min, refSeq, strand } = mrna
  return {
    _id: geneId,
    refSeq,
    type: 'gene',
    min,
    max,
    ...(strand === undefined ? {} : { strand }),
    children: { [_id]: mrna },
  }
}

/** The feature with each child passed through `change`; itself if none differs. */
function mapChildren(
  feature: AnnotationFeatureSnapshot,
  change: (child: AnnotationFeatureSnapshot) => AnnotationFeatureSnapshot,
): AnnotationFeatureSnapshot {
  const children = Object.entries(feature.children ?? {}).map(
    ([key, child]) => [key, child, change(child)] as const,
  )
  if (children.every(([, child, next]) => next === child)) {
    return feature
  }
  return {
    ...feature,
    children: Object.fromEntries(
      children.map(([key, child, next]) => [
        next === child ? key : next._id,
        next,
      ]),
    ),
  }
}

/** The feature, with a new gene above every mRNA in it that has none. */
export function withGenes(
  feature: AnnotationFeatureSnapshot,
  parent?: TypedFeature,
): AnnotationFeatureSnapshot {
  const inner = mapChildren(feature, (child) => withGenes(child, feature))
  return needsGene(inner, parent)
    ? geneAbove(inner, new ObjectID().toHexString())
    : inner
}

/** The IDs of the genes that `withGenes` made, which the feature did not hold. */
export function madeGeneIds(
  before: AnnotationFeatureSnapshot,
  after: AnnotationFeatureSnapshot,
): string[] {
  const held = new Set<string>()
  const walk = (
    feature: AnnotationFeatureSnapshot,
    visit: (id: string) => void,
  ) => {
    visit(feature._id)
    for (const child of Object.values(feature.children ?? {})) {
      walk(child, visit)
    }
  }
  walk(before, (id) => held.add(id))
  const made: string[] = []
  walk(after, (id) => {
    if (!held.has(id)) {
      made.push(id)
    }
  })
  return made
}

/** Gives a gene to the mRNAs of every feature a change adds at the top level. */
export function giveGenes(change: AddFeatureChange): void {
  const geneIds: string[] = []
  change.changes = change.changes.map((details) => {
    const { addedFeature, allIds, parentFeatureId } = details
    if (parentFeatureId) {
      return details
    }
    const feature = withGenes(addedFeature)
    if (feature === addedFeature) {
      return details
    }
    const made = madeGeneIds(addedFeature, feature)
    geneIds.push(...made)
    return {
      ...details,
      addedFeature: feature,
      ...(allIds && { allIds: [...made, ...allIds] }),
    }
  })
  if (geneIds.length > 0) {
    change.changedIds = [...geneIds, ...change.changedIds]
  }
}

function mrnasWithoutGene(
  feature: AnnotationFeatureSnapshot,
  parent?: TypedFeature,
): string[] {
  return [
    ...(needsGene(feature, parent) ? [feature._id] : []),
    ...Object.values(feature.children ?? {}).flatMap((child) =>
      mrnasWithoutGene(child, feature),
    ),
  ]
}

/**
 * The genes an edit of one top-level feature calls for: one for each mRNA that
 * had a gene, or was no mRNA, before the edit and now has none. An ID already
 * sent for an mRNA is kept.
 */
export function genesFor(
  before: AnnotationFeatureSnapshot,
  after: AnnotationFeatureSnapshot,
  sent?: GeneAt[],
): GeneAt[] | undefined {
  const had = new Set(mrnasWithoutGene(before))
  const genes = mrnasWithoutGene(after)
    .filter((mrnaId) => !had.has(mrnaId))
    .map((mrnaId) => ({
      geneId:
        sent?.find((gene) => gene.mrnaId === mrnaId)?.geneId ??
        new ObjectID().toHexString(),
      mrnaId,
    }))
  return genes.length > 0 ? genes : undefined
}

/** The feature with the type of one feature in it changed. */
export function withType(
  feature: AnnotationFeatureSnapshot,
  featureId: string,
  type: string,
): AnnotationFeatureSnapshot {
  if (feature._id === featureId) {
    return { ...feature, type }
  }
  return mapChildren(feature, (child) => withType(child, featureId, type))
}

/** A gene that has gained another child stays. */
function takeFromGene(
  feature: AnnotationFeatureSnapshot,
  geneId: string,
): AnnotationFeatureSnapshot {
  if (feature._id === geneId) {
    const parts = Object.values(feature.children ?? {})
    return parts.length === 1 ? parts[0] : feature
  }
  return mapChildren(feature, (child) => takeFromGene(child, geneId))
}

function placeBeneathGene(
  feature: AnnotationFeatureSnapshot,
  { geneId, mrnaId }: GeneAt,
): AnnotationFeatureSnapshot {
  if (feature._id === mrnaId) {
    return geneAbove(feature, geneId)
  }
  return mapChildren(feature, (child) =>
    placeBeneathGene(child, { geneId, mrnaId }),
  )
}

/** A top-level feature after the gene moves of a change; itself if unchanged. */
export function applyGenes(
  feature: AnnotationFeatureSnapshot,
  genes: GeneAt[],
  removeGenes: GeneAt[],
): AnnotationFeatureSnapshot {
  let result = feature
  for (const { geneId } of removeGenes) {
    result = takeFromGene(result, geneId)
  }
  for (const gene of genes) {
    result = placeBeneathGene(result, gene)
  }
  return result
}

export interface GeneMove {
  /** A feature that stays in the top-level feature the genes move in */
  anchorId: string
  genes: GeneAt[]
  removeGenes: GeneAt[]
}

/** The genes a change makes or takes away above features already stored. */
export function geneMoves(change: unknown): GeneMove[] {
  let moves: GeneMove[] = []
  if (isTypeChangeByName(change)) {
    moves = change.changes.map(({ featureId, genes, removeGenes }) => ({
      anchorId: featureId,
      genes: genes ?? [],
      removeGenes: removeGenes ?? [],
    }))
  } else if (isAddFeatureChange(change) || isDeleteFeatureChange(change)) {
    for (const { genes, parentFeatureId, removeGenes } of change.changes) {
      if (parentFeatureId) {
        moves.push({
          anchorId: parentFeatureId,
          genes: genes ?? [],
          removeGenes: removeGenes ?? [],
        })
      }
    }
  }
  return moves.filter(
    ({ genes, removeGenes }) => genes.length > 0 || removeGenes.length > 0,
  )
}
