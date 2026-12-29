import { CoreValidation, TypeChange } from '@apollo-annotation/shared'
import { describe, expect, it } from '@jest/globals'

function typeChange(newType: string) {
  return new TypeChange({
    typeName: 'TypeChange',
    changedIds: ['feature'],
    assembly: 'assembly',
    featureId: 'feature',
    oldType: 'gene',
    newType,
  })
}

describe('CoreValidation.frontendPreValidate', () => {
  it('rejects a type change to a type that is not a sequence feature', async () => {
    const result = await new CoreValidation().frontendPreValidate(
      typeChange('not_a_sequence_term'),
    )

    expect(result.error?.message).toBe(
      '"not_a_sequence_term" is not a valid SO sequence_feature term',
    )
  })

  // Sequence Ontology terms the type autocomplete offers from current releases.
  it.each([
    'bidirectional_promoter_lncRNA_gene',
    'precursor_RNA',
    'range_extender_element',
    'sense_intronic_lncRNA',
    'sense_intronic_lncRNA_gene',
    'sense_overlap_lncRNA',
    'sense_overlap_lncRNA_gene',
  ])('accepts a type change to %s', async (newType) => {
    const result = await new CoreValidation().frontendPreValidate(
      typeChange(newType),
    )

    expect(result.error).toBeUndefined()
  })
})
