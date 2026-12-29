/* eslint-disable @typescript-eslint/require-await */
import type { Change } from '@apollo-annotation/common'

import { isTypeChangeByName } from '../Changes/index.js'

import { Validation } from './Validation.js'
import soSequenceTypes from './soSequenceTypes.js'

export class CoreValidation extends Validation {
  name = 'Core' as const

  async frontendPreValidate(change: Change) {
    if (isTypeChangeByName(change)) {
      for (const subChange of change.changes) {
        if (!soSequenceTypes.includes(subChange.newType)) {
          return {
            validationName: this.name,
            error: {
              message: `"${subChange.newType}" is not a valid SO sequence_feature term`,
            },
          }
        }
      }
    }
    return { validationName: this.name }
  }

  async possibleValues(key: string) {
    if (key === 'type') {
      return soSequenceTypes
    }
    return
  }
}
