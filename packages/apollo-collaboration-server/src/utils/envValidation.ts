/**
 * The collaboration server's settings. A blank (empty or whitespace-only) value
 * is unset: an optional setting takes its default and a required one halts. Any
 * other value is used as written.
 */

import fs from 'node:fs'

import Joi from 'joi'

type Environment = Record<string, string | undefined>

const BLANK = Joi.string().allow('').pattern(/^\s*$/)

// Variables the server reads that the schema does not describe.
const NODE_VARIABLES = ['NODE_ENV', 'NODE_V8_COVERAGE']

const settings = {
  // Required
  URL: Joi.string().uri().required(),
  NAME: Joi.string().required(),
  MONGODB_URI: Joi.string(),
  MONGODB_URI_FILE: Joi.string(),
  FILE_UPLOAD_FOLDER: Joi.string().required(),
  GOOGLE_CLIENT_ID: Joi.string(),
  GOOGLE_CLIENT_ID_FILE: Joi.string(),
  GOOGLE_CLIENT_SECRET: Joi.string(),
  GOOGLE_CLIENT_SECRET_FILE: Joi.string(),
  MICROSOFT_CLIENT_ID: Joi.string(),
  MICROSOFT_CLIENT_ID_FILE: Joi.string(),
  MICROSOFT_CLIENT_SECRET: Joi.string(),
  MICROSOFT_CLIENT_SECRET_FILE: Joi.string(),
  MICROSOFT_TENANT: Joi.string(),
  OIDC_PROVIDERS: Joi.string(),
  JWT_SECRET: Joi.string(),
  JWT_SECRET_FILE: Joi.string(),
  // HS256 secret that verifies the inner JWT presented at /auth/exchange
  // (curatorium-backend signs with this; Apollo verifies). Required so
  // Apollo cannot start in a state where the exchange path silently
  // accepts unsigned tokens.
  CURATORIUM_EXCHANGE_SECRET: Joi.string().min(32).required(),
  // Optional aud/iss enforcement. When set,
  // JwtStrategy enforces a strict match against these values via passport-jwt.
  // Backward-compatible: unset means the upstream default (no aud/iss check).
  JWT_AUDIENCE: Joi.string().optional(),
  JWT_ISSUER: Joi.string().optional(),
  SESSION_SECRET: Joi.string(),
  SESSION_SECRET_FILE: Joi.string(),
  // Optional
  DESCRIPTION: Joi.string(),
  FEATURE_TYPE_ONTOLOGY_LOCATION: Joi.string(),
  PLUGIN_LOCATION: Joi.string(),
  SKIPPED_ATTRIBUTES_ON_COPY: Joi.string().default(''),
  INDEXED_IDS: Joi.string().default('gff_id'),
  ALLOW_ROOT_USER: Joi.boolean().default(false),
  ROOT_USER_PASSWORD: Joi.string(),
  ROOT_USER_PASSWORD_FILE: Joi.string(),

  PORT: Joi.number().default(3999),
  CORS: Joi.boolean().default(true),
  LOG_LEVELS: Joi.string()
    .custom((value) => {
      const errorMessage =
        'LOG_LEVELS must be a comma-separated list of log levels to output, where the possible values are: error, warn, log, debug, verbose'
      if (typeof value !== 'string') {
        throw new TypeError(errorMessage)
      }
      const levels = value.split(',')
      for (const level of levels) {
        if (!['log', 'error', 'warn', 'debug', 'verbose'].includes(level)) {
          throw new Error(errorMessage)
        }
      }
      return value
    })
    .default('log,warn,error'),
  // default for this is set in the refSeq mongoose schema
  CHUNK_SIZE: Joi.number(),
  DEFAULT_NEW_USER_ROLE: Joi.string()
    .valid('admin', 'user', 'readOnly', 'none')
    .default('none'),
  BROADCAST_USER_LOCATION: Joi.boolean().default(true),
  ALLOW_GUEST_USER: Joi.boolean().default(false),
  GUEST_USER_ROLE: Joi.string()
    .valid('admin', 'user', 'readOnly')
    .default('readOnly'),
  INITIAL_ADMIN_EMAIL: Joi.string().email(),
  ONLY_ALLOW_APPROVED_USERS: Joi.boolean().default(false),
  PLUGIN_URLS: Joi.string().custom((value) => {
    const errorMessage =
      'PLUGIN_URLS must be a comma-separated list of plugin URLs'
    if (typeof value !== 'string') {
      throw new TypeError(errorMessage)
    }
    const urls = value.split(',')
    for (const url of urls) {
      try {
        new URL(url)
      } catch {
        throw new Error(errorMessage)
      }
    }
    return value
  }),
  PLUGIN_URLS_FILE: Joi.string(),
  OAUTH_HTTP_PROXY: Joi.string(),
  ALLOWED_REDIRECT_ORIGINS: Joi.string()
    .custom((value) => {
      if (typeof value !== 'string') {
        throw new TypeError('ALLOWED_REDIRECT_ORIGINS must be a string')
      }
      for (const origin of value.split(',')) {
        try {
          new URL(origin.trim())
        } catch {
          throw new Error(
            'ALLOWED_REDIRECT_ORIGINS must be a comma-separated list of origins, e.g. https://jbrowse.example.org',
          )
        }
      }
      return value
    })
    .allow(''),
}

export const validationSchema = Joi.object(settings)
  .fork(Object.keys(settings), (setting) => setting.empty(BLANK))
  .xor('MONGODB_URI', 'MONGODB_URI_FILE')
  .oxor('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_ID_FILE')
  .oxor('GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_SECRET_FILE')
  .oxor('MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_ID_FILE')
  .oxor('MICROSOFT_CLIENT_SECRET', 'MICROSOFT_CLIENT_SECRET_FILE')
  .xor('JWT_SECRET', 'JWT_SECRET_FILE')
  .xor('SESSION_SECRET', 'SESSION_SECRET_FILE')
  .oxor('PLUGIN_URLS', 'PLUGIN_URLS_FILE')
  .oxor('ROOT_USER_PASSWORD', 'ROOT_USER_PASSWORD_FILE')
  // A root user password is required if ALLOW_ROOT_USER is true
  .when(
    Joi.object({
      ALLOW_ROOT_USER: Joi.boolean().invalid(true).empty(BLANK),
    }).unknown(),
    {
      otherwise: Joi.object().or(
        'ROOT_USER_PASSWORD',
        'ROOT_USER_PASSWORD_FILE',
      ),
    },
  )

/**
 * Delete the blank settings, and blank Node variables, from an environment. A
 * key an environment already holds, a blank one included, is not filled from the
 * env file or from the schema's default.
 */
export function removeBlankSettings(env: Environment) {
  for (const name of [...NODE_VARIABLES, ...Object.keys(settings)]) {
    if (env[name]?.trim() === '') {
      Reflect.deleteProperty(env, name)
    }
  }
}

/**
 * The secret that signs session cookies: SESSION_SECRET as written, or the
 * trimmed content of SESSION_SECRET_FILE.
 *
 * @throws Error when neither setting holds a value, or the file holds none.
 */
export function resolveSessionSecret(env: Environment) {
  const { SESSION_SECRET, SESSION_SECRET_FILE } = env
  if (SESSION_SECRET?.trim()) {
    return SESSION_SECRET
  }
  if (!SESSION_SECRET_FILE?.trim()) {
    throw new Error(
      'No SESSION_SECRET or SESSION_SECRET_FILE found in .env file',
    )
  }
  const secret = fs.readFileSync(SESSION_SECRET_FILE, 'utf8').trim()
  if (!secret) {
    throw new Error(
      `SESSION_SECRET_FILE ${SESSION_SECRET_FILE} holds no secret`,
    )
  }
  return secret
}
