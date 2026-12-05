/**
 * No file in the apollo fork carries a real credential literal.
 *
 * A secret committed to a tracked file is disclosed to everyone who can read
 * the repository and to every clone and mirror of it, and no later edit takes
 * that back: the value stays in history. Fixtures need a credential only to
 * prove the code reads one, so the value itself is never load-bearing. Test
 * values use the all-zero placeholder, which belongs to nobody and cannot
 * authenticate anywhere.
 *
 * This package is a fork: upstream's own committed development credentials are
 * accepted as they stand, and an upstream file is never edited in a fork. Every
 * file git tracks or would offer to add is judged, so a new file is judged
 * without being named anywhere, and what is accepted is named line by line in
 * ACCEPTED_LINES.
 *
 * Two independent rules decide a line. The first judges a secret-shaped literal
 * assigned to a name that reads as a credential; the second judges a token
 * whose own shape identifies its issuer, which is a credential whatever it is
 * called. Both are narrower than a general entropy test on purpose: a guard
 * that cries wolf gets an exclusion added to it and then guards nothing.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { repositoryFiles } from './repository-files.test-support.js'

const PLACEHOLDER = '00000000-0000-0000-0000-000000000000'

// The seeded secret manifest carries one unfilled placeholder per key, and
// resolve_secret treats a stored value beginning with this prefix as unset and
// mints a fresh secret over it, so such a value never reaches a pod and
// authenticates nowhere. A placeholder that spells out the width it wants passes
// 40 characters while mixing classes, which is the written-out phrase the shape
// rule is documented not to judge. The prefix is what that code tests, so it is
// what this admits: a value carrying the word anywhere later is replaced by
// nothing and stays judged.
const BOOTSTRAP_PLACEHOLDER_PREFIX = 'CHANGE_ME'

// The credential-shaped lines accepted as they stand, each named by the SHA-256
// of the line with its surrounding whitespace removed: upstream's committed
// development credentials, the vendored Yarn release, and the synthetic samples
// of this file. An edited line has another digest, so it is judged.
const ACCEPTED_LINES: Record<string, string[]> = {
  '.yarn/releases/yarn-4.18.0.cjs': [
    'c286dc1ca5992c689cc0042a62f80fd7f00b29d906b10c3c9e6939d7d9447320',
    '66babed4c6e21b5285f28529d24b0b2921a5e5d9e49ea4cff74542729c3841d6',
  ],
  'packages/apollo-cli/test_data/complete_config.yml': [
    '0626cbbcfbbe30562a2365cb46ad54751b0040463deeca93f95f298d9abcd8e5',
  ],
  'packages/apollo-cli/test_data/nameAsNumber.yml': [
    '4b461d3ac18f708a95d49bcd5f18634575a865ccf0bcf85812b1c1b7003335a1',
  ],
  'packages/apollo-collaboration-server/.development.env': [
    'b64735682067ef44514ad5266a9e2b8e7a8fd79b1f34893dcc81e81693605bbd',
    'f8ed7f11ad55a6b80ac63dd2b14a5d2f64e019ddd9504f41b46002dc7f6b626f',
  ],
  'packages/apollo-collaboration-server/src/authentication/no-real-credentials.spec.ts':
    [
      'f96e8d6dc5bb01dca6bfcbf22cefa55a653e84ddbb41e850d5f0350e4d5a91e3',
      'fd99d8f16552fd9fa8c0db3cb586a62b302d2dc97444535cf8d13031d10d0f8e',
      '04e527cec402cbbdada3c52c625decd779ff06fdea08ea8fc880ec20729f495f',
      '47c6210cce5d852dfbeb6c6f6e8f128c613a65f2dd2c4b2c90c4808fe54dba38',
      '0d3cf5a9343815aff08c1fac74740d2dadc2f0c17e7dcd6726dd9bf5e08185b7',
      '9722d13c8c3f08b6bb194e640e39095345dc1a9c54554f61ba6c8d9933d0fbf2',
      '170571bfad00eafb9a0deda73dfe0cb30b3d8d613f740060f79bad22bd6a123a',
      '3c894f33d2cf52e77ee8e48ed6e3b00f930f511ef060968d98a200cf83e16111',
      '8db919ba20b6e9110356105efb657d09bbf254800f6a627c917bfb7c420fa1de',
    ],
  'packages/website/docs/03-multi-user/02-installation/04-configuration-options.md':
    [
      'b64735682067ef44514ad5266a9e2b8e7a8fd79b1f34893dcc81e81693605bbd',
      'f8ed7f11ad55a6b80ac63dd2b14a5d2f64e019ddd9504f41b46002dc7f6b626f',
    ],
}

// A name reads as a credential when one of these words appears anywhere in it,
// so ORCID_CLIENT_SECRET, clientSecret and orcid-client-secret are one case.
// Comparison is on the lowercased name: YAML and JSON keys are conventionally
// lowercase, and a case-sensitive check passes over every one of them.
const CREDENTIAL_WORDS = [
  'secret',
  'token',
  'password',
  'passwd',
  'credential',
  'apikey',
  'api_key',
  'api-key',
  'privatekey',
  'private_key',
  'private-key',
  'accesskey',
  'access_key',
  'access-key',
  'authorization',
  'authorisation',
]

// Words too short or too common to be substrings. They count only as a whole
// name, so `pw` is judged and `PRIMARY_KEY` and `AUTHOR` are not.
const BARE_CREDENTIAL_NAMES = new Set(['pw', 'pwd', 'pass', 'key', 'auth'])

// Name and value are each captured from a positive class - the characters an
// identifier and a generated secret are actually written in. Anything that is in
// neither class, nor a separator, nor whitespace, is decoration and is matched
// without being captured, so quoting, markdown emphasis, inline code, an HTML
// tag or sentence punctuation never enters the value and never breaks the
// anchored shape rules below. Capturing by exclusion instead - a denylist of
// terminator characters - is what let a value wrapped in backticks pass.
const DECORATION = String.raw`[^A-Za-z0-9_.+/=:\s-]*`
const ASSIGNMENT = new RegExp(
  String.raw`(?<name>[A-Za-z_][A-Za-z0-9_.-]*)${DECORATION}\s*(?::=|[:=])\s*${DECORATION}` +
    String.raw`(?<value>[A-Za-z0-9+/=._-]*[A-Za-z0-9+/=_-])`,
  'g',
)

// A value carrying a separator may hold an assignment of its own, as
// `--from-literal=NAME=VALUE` does. Matches are non-overlapping in every regex
// engine these guards are written in, so the outer pair swallows the inner one
// and the scan resumes past both; each captured value is therefore scanned again.
const SEPARATOR_INSIDE = /[:=]/
const MAX_NESTED_ASSIGNMENTS = 4

const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const HEX_TOKEN = /^[0-9a-fA-F]{32,}$/

// A long unbroken base64 run is how a randomly generated key of 32 bytes or
// more is written down. Length alone is not the test: a written-out English
// placeholder reaches 60 characters just as easily, and judging it would make
// the guard cry wolf. Generated material also mixes character classes, and a
// phrase a human typed does not, so both conditions must hold.
// The alphabet covers URL-safe base64 (`-` and `_`) as well as standard, because
// the URL-safe form is what this stack actually mints: `secrets.token_urlsafe(32)`
// for every callback HMAC and personal access token, and `Fernet.generate_key()`
// for every encryption key. Restricting the class to `+/` did not merely miss a
// variant spelling - it admitted those values whenever their random bytes encoded
// a `-` or `_`, which at 43 characters is nearly every one of them.
const BASE64_TOKEN = /^[A-Za-z0-9+/_-]{40,}={0,2}$/
const HAS_LOWER = /[a-z]/
const HAS_UPPER = /[A-Z]/
const HAS_DIGIT = /[0-9]/

const JWT = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/

// Issuer-prefixed tokens. The prefix is assigned by the issuing service, so a
// value carrying one is a real credential regardless of the name it is bound to
// and regardless of whether it is bound to a name at all. Each branch requires
// the token body length: without it, prose that merely names a prefix is
// reported, and every document discussing this guard becomes a failure.
const PROVIDER_TOKEN_BODY =
  String.raw`gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}` +
  String.raw`|sk-proj-[A-Za-z0-9_-]{32,}|sk-[A-Za-z0-9]{32,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}` +
  String.raw`|GOCSPX-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ya29\.[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}` +
  String.raw`|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|dop_v1_[a-f0-9]{40,}|shpat_[a-f0-9]{32}`
const PROVIDER_TOKEN = new RegExp(`(?:${PROVIDER_TOKEN_BODY})`)
const PROVIDER_TOKEN_ANCHORED = new RegExp(`^(?:${PROVIDER_TOKEN_BODY})`)

// A PEM private key block whose body carries real key material. The body is
// read across escaped newlines as well as real ones, because a single-line
// string is how a key most often reaches a fixture.
const PEM_PRIVATE_KEY =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----([\s\S]*?)-----END/g
const PEM_BODY_MATERIAL = /[A-Za-z0-9+/]+/g

// Total base64 content, not the longest run: a real key is wrapped at 64
// columns, so run length says nothing about it. An RSA-2048 body is about 1600
// characters and the smallest useful EC key about 200, while a truncated
// fixture is a few dozen.
const PEM_MINIMUM_KEY_MATERIAL = 200

/**
 * The fork root, found by walking up for the two files only it carries. Anchor
 * on markers rather than on a relative hop so the guard survives being run from
 * the package directory, the fork root, or anywhere between.
 */
function forkRoot(): string {
  let directory = process.cwd()
  for (;;) {
    if (
      existsSync(path.join(directory, 'pixi.toml')) &&
      existsSync(path.join(directory, '.yarnrc.yml'))
    ) {
      return directory
    }
    const parent = path.dirname(directory)
    if (parent === directory) {
      throw new Error('no apollo fork root above the working directory')
    }
    directory = parent
  }
}

function isCredentialName(name: string): boolean {
  const lowered = name.toLowerCase()
  if (BARE_CREDENTIAL_NAMES.has(lowered)) {
    return true
  }
  return CREDENTIAL_WORDS.some((word) => lowered.includes(word))
}

function looksGenerated(value: string): boolean {
  return HAS_LOWER.test(value) && HAS_UPPER.test(value) && HAS_DIGIT.test(value)
}

function isSecretShaped(value: string): boolean {
  if (value === PLACEHOLDER || value.startsWith(BOOTSTRAP_PLACEHOLDER_PREFIX)) {
    return false
  }
  if (UUID.test(value) || HEX_TOKEN.test(value)) {
    return true
  }
  if (BASE64_TOKEN.test(value) && looksGenerated(value)) {
    return true
  }
  return PROVIDER_TOKEN_ANCHORED.test(value) || JWT.test(value)
}

/** Whether one line carries a credential, by either of the two rules. */
function lineOffends(line: string): boolean {
  if (PROVIDER_TOKEN.test(line)) {
    return true
  }
  // Every rescan is over a strictly shorter string, and the depth is bounded so
  // a pathological line cannot drive the scan indefinitely.
  let texts = [line]
  for (let depth = 0; depth < MAX_NESTED_ASSIGNMENTS; depth += 1) {
    const nested: string[] = []
    for (const text of texts) {
      for (const match of text.matchAll(ASSIGNMENT)) {
        const groups = match.groups as { name: string; value: string }
        if (isCredentialName(groups.name) && isSecretShaped(groups.value)) {
          return true
        }
        if (SEPARATOR_INSIDE.test(groups.value)) {
          nested.push(groups.value)
        }
      }
    }
    if (nested.length === 0) {
      return false
    }
    texts = nested
  }
  return false
}

/** Whether a file's whole text carries a PEM private key with real material. */
function textOffendsWithPem(text: string): boolean {
  for (const match of text.matchAll(PEM_PRIVATE_KEY)) {
    const body = match[1] ?? ''
    let material = 0
    for (const run of body.matchAll(PEM_BODY_MATERIAL)) {
      material += run[0].length
    }
    if (material >= PEM_MINIMUM_KEY_MATERIAL) {
      return true
    }
  }
  return false
}

function digest(line: string): string {
  return createHash('sha256').update(line.trim()).digest('hex')
}

describe('no real credentials in the fork', () => {
  it('reports no unaccepted credential-shaped literal in any file', () => {
    const root = forkRoot()
    const offenders: string[] = []
    for (const relative of repositoryFiles(root)) {
      const text = readFileSync(path.join(root, relative), 'utf8')
      const accepted = ACCEPTED_LINES[relative] ?? []
      for (const [index, line] of text.split('\n').entries()) {
        if (lineOffends(line) && !accepted.includes(digest(line))) {
          offenders.push(`${relative}:${index + 1}`)
        }
      }
      if (textOffendsWithPem(text)) {
        offenders.push(`${relative}: PEM private key with real material`)
      }
    }
    // Offending lines are named without their values, deliberately.
    expect(offenders).toEqual([])
  })

  it('judges the whole checkout and accepts only lines it still holds', () => {
    // Canary. A listing that reaches nothing passes without judging anything,
    // and an acceptance that matches no line is one nobody can account for.
    const root = forkRoot()
    const files = repositoryFiles(root)
    expect(files.length).toBeGreaterThan(500)
    expect(files).toEqual(
      expect.arrayContaining([
        '.github/workflows/deploy.yml',
        '.github/workflows/deploy/compose.test.mjs',
        '.github/workflows/deploy/compose.yml',
        '.github/workflows/deploy/deploy.test.mjs',
        '.github/workflows/deploy/tsconfig.json',
        'pixi.toml',
      ]),
    )
    for (const [relative, accepted] of Object.entries(ACCEPTED_LINES)) {
      const offending = readFileSync(path.join(root, relative), 'utf8')
        .split('\n')
        .filter((line) => lineOffends(line))
        .map((line) => digest(line))
      expect([relative, [...new Set(offending)].sort()]).toEqual([
        relative,
        [...accepted].sort(),
      ])
    }
  })

  it('admits and rejects the sample lines it claims to', () => {
    // Both directions, pinned together. Without the rejected cases this guard
    // could pass by matching nothing at all, which is exactly how the
    // disclosure it exists to stop went unnoticed. Every admitted case must be
    // admitted for a stated reason, not because the pattern never looked at it.
    const real = 'ff62a1de-4f1c-4d2b-9f7e-2b8c1a0d5e33'
    const admitted = [
      `ORCID_CLIENT_SECRET="${PLACEHOLDER}"`,
      `        orcid-client-secret: ${PLACEHOLDER}`,
      `{"ORCID_CLIENT_SECRET": "${PLACEHOLDER}"}`,
      'ORCID_CLIENT_ID="a-client-id-is-not-a-credential"',
      `const assemblyUuid = "${real}"`,
      `PRIMARY_KEY = "${real}"`,
      `AUTHOR = "${real}"`,
      // An issuer prefix named in prose is not a token. Requiring the body
      // length is what separates the two.
      'prose naming the ghp_ prefix, or AKIA, carries no token',
      // Decoration is tolerated around a name and a value, not treated as part
      // of either, so a name that merely reads as a credential in prose still
      // forms no pair and a path-shaped value is still no secret.
      'we set the ORCID_CLIENT_SECRET in the env file',
      'token: docs/plans/reviews/a-review-r1.md',
      // An unfilled bootstrap placeholder. resolve_secret treats any value
      // beginning CHANGE_ME as unset and mints a fresh secret over it, so such a
      // value never reaches a pod and authenticates nowhere. The seeded manifest
      // writes one per key, and a placeholder spelling out the width it wants
      // passes 40 characters while mixing classes, which is the written-out
      // phrase the shape rule is documented not to judge.
      'CURATORIUM_JWT_SECRET: "CHANGE_ME_replace_with_a_64_byte_hex_signing_secret"',
    ]
    for (const line of admitted) {
      expect([line, lineOffends(line)]).toEqual([line, false])
    }

    const rejected = [
      `CURATORIUM_APOLLO_JWT_SECRET="${real}"`,
      `ORCID_CLIENT_SECRET: ${real}`,
      `        orcid-client-secret: ${real}`,
      `nextcloud_app_password: ${real}`,
      `const clientSecret = "${real}"`,
      `pw = "${real}"`,
      `{"NEXTCLOUD_APP_PASSWORD": "${real}"}`,
      `export SLURM_CALLBACK_TOKEN=${real}`,
      `API_KEY = "${real}"`,
      'SECRET = "a3f9c2e81b7d45069af3c2e8b1d7405963fa2c1e"',
      'API_TOKEN = "ghp_16C7e42F292c6912E7710c838347Ae178B4a"',
      'API_KEY = "AKIAIOSFODNN7EXAMPLE"',
      'TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.aBcDeFgHiJkLmNoPqRsTuVwXyZ01234"',
      // URL-safe base64, 43 characters carrying both `-` and `_`: the shape of
      // `secrets.token_urlsafe(32)`, and of a Fernet key with its trailing pad.
      // Synthetic - authenticates nowhere.
      'SLURM_CALLBACK_TOKEN = "aB3dEf5GhI7jKl9MnO1pQr3StU5vWx7YzA9bCd-Ef_h"',
      'USER_CREDENTIALS_ENCRYPTION_KEY = "aB3dEf5GhI7jKl9MnO1pQr3StU5vWx7YzA9bCd-Ef_h="',
      'aBareNameButAnIssuerPrefixedToken = ghp_16C7e42F292c6912E7710c838347Ae178B4a',
      // Decoration around the name or the value. A guard whose value class is a
      // denylist of terminators captures the decoration too, fails its own
      // anchored shape test, and reports the line clean - which is how two real
      // values sat in tracked markdown while this guard passed.
      `\`ORCID_CLIENT_SECRET=${real}\``,
      `The value was ORCID_CLIENT_SECRET=${real}.`,
      `**ORCID_CLIENT_SECRET**: \`${real}\``,
      `~~ORCID_CLIENT_SECRET~~=${real}`,
      `<code>ORCID_CLIENT_SECRET=${real}</code>`,
      `ORCID_CLIENT_SECRET=${real}!`,
      `was ORCID_CLIENT_SECRET=${real}?`,
      `ORCID_CLIENT_SECRET=\u201C${real}\u201D`,
      `{orcid_client_secret: ${real}}`,
      // An assignment nested inside the value of an outer one. A
      // non-overlapping scan binds the outer pair and steps over the inner.
      `kubectl create secret generic x --from-literal=orcid-client-secret=${real}`,
      `--opt=--from-literal=orcid-client-secret=${real}`,
      // The bootstrap placeholder is admitted by its PREFIX, matching what
      // resolve_secret tests. A value merely carrying the word later on is
      // replaced by nothing and is still a credential.
      'SECRET = "not_CHANGE_ME_aB3dEf5GhI7jKl9MnO1pQr3StU5vWx7YzA9bCd-Ef_h"',
      // Case-sensitively, as resolve_secret tests it. A lowercased spelling is
      // not the placeholder that code replaces, so a value wearing it is live
      // and stays judged.
      'SECRET = "change_me_aB3dEf5GhI7jKl9MnO1pQr3StU5vWx7YzA9bCd-Ef_h"',
    ]
    for (const line of rejected) {
      expect([line, lineOffends(line)]).toEqual([line, true])
    }
  })

  it('admits a placeholder PEM and rejects one carrying real material', () => {
    const placeholder =
      '-----BEGIN PRIVATE KEY-----\nunit-test\n-----END PRIVATE KEY-----\n'
    expect(textOffendsWithPem(placeholder)).toBe(false)

    const material =
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDe'.repeat(8)
    const key = `-----BEGIN RSA PRIVATE KEY-----\n${material}\n-----END RSA PRIVATE KEY-----\n`
    expect(textOffendsWithPem(key)).toBe(true)
    expect(textOffendsWithPem(key.replaceAll('\n', String.raw`\n`))).toBe(true)

    // A real key is wrapped at 64 columns, so no single run reaches the
    // threshold; only the total does.
    const wrapped = (material.match(/.{1,64}/g) ?? []).join('\n')
    expect(
      textOffendsWithPem(
        `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----\n`,
      ),
    ).toBe(true)
  })
})
