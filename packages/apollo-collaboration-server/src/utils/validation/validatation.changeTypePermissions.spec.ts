import { changes } from '@apollo-annotation/shared'
import { describe, expect, it } from '@jest/globals'

import { Role } from '../role/role.enum.js'

import { getRequiredRoleForChange } from './validatation.changeTypePermissions.js'

/** The changes that edit annotations. Every other change needs admin. */
const annotationChanges = [
  'AddFeatureChange',
  'DeleteFeatureChange',
  'FeatureAttributeChange',
  'LocationEndChange',
  'LocationStartChange',
  'MergeExonsChange',
  'MergeTranscriptsChange',
  'SplitExonChange',
  'StrandChange',
  'TypeChange',
  'UndoMergeExonsChange',
  'UndoMergeTranscriptsChange',
  'UndoSplitExonChange',
]

const registeredChanges = Object.keys(changes)

describe('getRequiredRoleForChange', () => {
  it('has the registered change types to check', () => {
    expect(registeredChanges).toEqual(
      expect.arrayContaining([
        ...annotationChanges,
        'AddAssemblyAliasesChange',
        'AddAssemblyFromExternalChange',
        'ImportJBrowseConfigChange',
      ]),
    )
    expect(registeredChanges.length).toBeGreaterThanOrEqual(24)
  })

  it.each(registeredChanges)('requires the stated role for %s', (name) => {
    expect(getRequiredRoleForChange(name)).toBe(
      annotationChanges.includes(name) ? Role.User : Role.Admin,
    )
  })

  it.each(['UnlistedChange', 'constructor', '__proto__', ''])(
    'requires admin for the unlisted name "%s"',
    (name) => {
      expect(getRequiredRoleForChange(name)).toBe(Role.Admin)
    },
  )
})
