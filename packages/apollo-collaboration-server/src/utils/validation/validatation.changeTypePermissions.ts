import type { changes } from '@apollo-annotation/shared'

import { Role } from '../role/role.enum.js'

// Keyed by every registered change type, so a type without a role fails to
// compile
const requiredRoles: Record<keyof typeof changes, Role> = {
  AddAssemblyAliasesChange: Role.Admin,
  AddAssemblyAndFeaturesFromFileChange: Role.Admin,
  AddAssemblyFromExternalChange: Role.Admin,
  AddAssemblyFromFileChange: Role.Admin,
  AddFeatureChange: Role.User,
  AddFeaturesFromFileChange: Role.Admin,
  AddRefSeqAliasesChange: Role.Admin,
  AddUserChange: Role.Admin,
  DeleteAssemblyChange: Role.Admin,
  DeleteFeatureChange: Role.User,
  DeleteUserChange: Role.Admin,
  FeatureAttributeChange: Role.User,
  ImportJBrowseConfigChange: Role.Admin,
  LocationEndChange: Role.User,
  LocationStartChange: Role.User,
  MergeExonsChange: Role.User,
  MergeTranscriptsChange: Role.User,
  SplitExonChange: Role.User,
  StrandChange: Role.User,
  TypeChange: Role.User,
  UndoMergeExonsChange: Role.User,
  UndoMergeTranscriptsChange: Role.User,
  UndoSplitExonChange: Role.User,
  UserChange: Role.Admin,
}

export function getRequiredRoleForChange(changeName: string) {
  return Object.hasOwn(requiredRoles, changeName)
    ? requiredRoles[changeName as keyof typeof changes]
    : Role.Admin
}
