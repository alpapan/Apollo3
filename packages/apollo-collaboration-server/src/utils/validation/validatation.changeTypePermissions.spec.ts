import { describe, expect, it } from '@jest/globals'

import { Role } from '../role/role.enum.js'

import { getRequiredRoleForChange } from './validatation.changeTypePermissions.js'

describe('getRequiredRoleForChange', () => {
  it('requires admin for AddAssemblyFromExternalChange', () => {
    expect(getRequiredRoleForChange('AddAssemblyFromExternalChange')).toBe(
      Role.Admin,
    )
  })
})
