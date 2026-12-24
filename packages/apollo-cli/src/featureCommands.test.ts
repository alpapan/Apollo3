/**
 * The changes `feature add` and `feature copy` send to the server. The commands
 * run in this process against a stand-in HTTP server on the loopback interface,
 * which answers the reads they make and records the change they post.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { type Command, Config, Help } from '@oclif/core'

import Delete from './commands/assembly/delete.js'
import Add from './commands/feature/add.js'
import Copy from './commands/feature/copy.js'
import EditCoords from './commands/feature/edit-coords.js'

const PACKAGE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
const TIMEOUT = { timeout: 15_000 }

const FIRST = 'a'.repeat(24)
const SECOND = 'b'.repeat(24)
const ASSEMBLIES = [
  { _id: FIRST, name: 'first', aliases: ['shared'] },
  { _id: SECOND, name: 'second', aliases: ['other', 'shared'] },
]
// Both assemblies name a sequence ctgA; only the second has ctgB
const REFSEQS = [
  { _id: '1'.repeat(24), name: 'ctgA', assembly: FIRST, length: 1000 },
  { _id: '2'.repeat(24), name: 'ctgA', assembly: SECOND, length: 1000 },
  {
    _id: '3'.repeat(24),
    name: 'ctgB',
    assembly: SECOND,
    length: 1000,
    aliases: ['chrB'],
  },
]

const SOURCE_ID = 'c'.repeat(24)
const SOURCE = {
  _id: SOURCE_ID,
  refSeq: REFSEQS[0]._id,
  type: 'gene',
  min: 10,
  max: 60,
  strand: -1,
  attributes: { gff_id: ['gene1'], Parent: ['region1'] },
  children: {
    mrna: {
      _id: 'mrna',
      refSeq: REFSEQS[0]._id,
      type: 'mRNA',
      min: 10,
      max: 50,
      strand: -1,
      attributes: { gff_id: ['mrna1'] },
      children: {
        exon: {
          _id: 'exon',
          refSeq: REFSEQS[0]._id,
          type: 'exon',
          min: 20,
          max: 30,
        },
      },
    },
  },
}

interface Sent {
  _id: string
  refSeq: string
  type: string
  min: number
  max: number
  strand?: number
  attributes?: Record<string, string[]>
  children?: Record<string, Sent>
}

interface Details {
  addedFeature: Sent
  allIds?: string[]
}

type Change = Details & {
  assembly: string
  changedIds: string[]
  changes: Details[]
}

let posted: Change[] = []

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const [resource, id] = url.pathname.slice(1).split('/')
  let body = ''
  request.on('data', (chunk: Buffer) => {
    body += chunk.toString()
  })
  request.on('end', () => {
    let reply: unknown
    if (request.method === 'POST' && resource === 'changes') {
      posted.push(JSON.parse(body) as Change)
      reply = {}
    } else if (resource === 'assemblies') {
      reply = id ? ASSEMBLIES.find((a) => a._id === id) : ASSEMBLIES
    } else if (resource === 'refSeqs') {
      const assembly = url.searchParams.get('assembly')
      reply = id
        ? REFSEQS.find((r) => r._id === id)
        : REFSEQS.filter((r) => !assembly || r.assembly === assembly)
    } else if (resource === 'features' && id === SOURCE_ID) {
      reply = SOURCE
    }
    response.writeHead(reply === undefined ? 404 : 200, {
      'content-type': 'application/json',
    })
    response.end(JSON.stringify(reply ?? {}))
  })
})

let dir = ''
let configFile = ''
let oclif: Config

// A command run without its optional argument waits on stdin unless that is a
// terminal, and a refused command sets the exit code of the process running it
const { isTTY } = process.stdin
const { exitCode } = process

before(async () => {
  process.stdin.isTTY = true
  oclif = await Config.load(PACKAGE_DIR)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apollo-cli-feature-'))
  configFile = path.join(dir, 'config.yml')
  fs.writeFileSync(
    configFile,
    `default:\n  address: http://127.0.0.1:${port}\n  accessToken: token\n`,
  )
})

after(() => {
  process.stdin.isTTY = isTTY
  process.exitCode = exitCode
  server.closeAllConnections()
  server.close()
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })
})

beforeEach(() => {
  posted = []
})

async function add(featureJSON: unknown) {
  await Add.run(
    [JSON.stringify(featureJSON), '--config-file', configFile],
    oclif,
  )
  assert.equal(posted.length, 1)
  return posted[0]
}

/** A feature and its descendants as [type, min, max, refSeq] rows */
function rows(feature: Sent): unknown[] {
  return [
    [feature.type, feature.min, feature.max, feature.refSeq],
    ...Object.values(feature.children ?? {}).flatMap((child) => rows(child)),
  ]
}

function ids(feature: Sent): string[] {
  return [
    feature._id,
    ...Object.values(feature.children ?? {}).flatMap((child) => ids(child)),
  ]
}

void describe('feature add with a JSON list', () => {
  void test('sends the children of each feature', TIMEOUT, async () => {
    const change = await add([
      {
        assembly: 'second',
        refSeq: 'ctgB',
        min: 1,
        max: 90,
        type: 'gene',
        children: [
          {
            min: 1,
            max: 50,
            type: 'mRNA',
            children: [{ min: 1, max: 20, type: 'exon' }],
          },
        ],
      },
      { assembly: 'second', refSeq: 'ctgB', min: 100, max: 200, type: 'gene' },
    ])

    const ctgB = REFSEQS[2]._id
    assert.deepEqual(
      change.changes.map((c) => rows(c.addedFeature)),
      [
        [
          ['gene', 1, 90, ctgB],
          ['mRNA', 1, 50, ctgB],
          ['exon', 1, 20, ctgB],
        ],
        [['gene', 100, 200, ctgB]],
      ],
    )
    assert.deepEqual(
      [...change.changedIds].sort(),
      change.changes.flatMap((c) => ids(c.addedFeature)).sort(),
    )
  })

  void test(
    'resolves each sequence name within the assembly',
    TIMEOUT,
    async () => {
      const feature = { assembly: 'second', refSeq: 'ctgA', type: 'gene' }
      const change = await add([
        { ...feature, min: 1, max: 10 },
        { ...feature, min: 20, max: 30 },
      ])

      assert.equal(change.assembly, SECOND)
      assert.deepEqual(
        change.changes.map((c) => c.addedFeature.refSeq),
        [REFSEQS[1]._id, REFSEQS[1]._id],
      )
    },
  )
})

class RenderedHelp extends Help {
  page(command: Command.Loadable) {
    return stripVTControlCharacters(this.formatCommand(command))
  }
}

function helpText() {
  const columns = process.env.OCLIF_COLUMNS
  process.env.OCLIF_COLUMNS = '80'
  try {
    return new RenderedHelp(oclif, { maxWidth: 80 }).page({
      id: 'feature add',
      examples: Add.examples,
      flags: {},
      args: {},
    } as unknown as Command.Loadable)
  } finally {
    if (columns === undefined) {
      delete process.env.OCLIF_COLUMNS
    } else {
      process.env.OCLIF_COLUMNS = columns
    }
  }
}

function addSection(file: string) {
  const text = fs.readFileSync(path.join(PACKAGE_DIR, file), 'utf8')
  const start = text.indexOf('## `apollo feature add [FEATURE-JSON]`')
  return text.slice(start, text.indexOf('## `apollo feature add-child`'))
}

/**
 * The commands printed under EXAMPLES that pass JSON, as a reader would copy
 * them: each run of lines indented by four or more spaces is one command.
 */
function jsonCommands(text: string) {
  const [, examples] = text.split(/^ *EXAMPLES$/m)
  return (examples.split('```')[0].match(/(?:^ {4}.*\n?)+/gm) ?? [])
    .map((command) => command.replace(/^ *\$ /, ''))
    .filter((command) => !command.includes('--assembly'))
}

const SOURCES = [
  { name: 'the help', read: helpText },
  { name: 'the README', read: () => addSection('README.md') },
  {
    name: 'the website guide',
    read: () =>
      addSection('../website/docs/03-multi-user/03-guides/04-cli/feature.md'),
  },
]

void describe('the JSON examples of feature add, run in a shell', () => {
  for (const { name, read } of SOURCES) {
    void test(`work as printed in ${name}`, TIMEOUT, async () => {
      const commands = jsonCommands(read())
      assert.equal(commands.length, 3)
      for (const command of commands) {
        posted = []
        // A stand-in `apollo` that prints the JSON it was given
        const script = `apollo() { if [ $# -gt 2 ]; then printf %s "$3"; else cat; fi; }\n${command}`
        const json = execFileSync('bash', ['-c', script], {
          encoding: 'utf8',
          input: '',
          timeout: 10_000,
        })
          .replaceAll('<assemblyNameOrId>', 'second')
          .replaceAll('<refSeqNameOrId>', 'ctgB')
        await add(JSON.parse(json))
      }
    })
  }
})

const BEYOND = /beyond the bounds of the reference sequence/
const BEFORE = /before the start of the reference sequence/
const ELSEWHERE = /is not in assembly/
const gene = { assembly: 'second', refSeq: 'ctgB', type: 'gene' }

/** A gene on ctgB whose grandchild names the given sequence */
function nested(refSeq: string) {
  const exon = { refSeq, min: 1, max: 9, type: 'exon' }
  const mrna = { min: 1, max: 9, type: 'mRNA', children: [exon] }
  return JSON.stringify({ ...gene, min: 1, max: 9, children: [mrna] })
}

const REFUSED = [
  {
    name: 'a child naming another sequence',
    args: [nested('ctgA')],
    says: /child feature names reference sequence/,
  },
  {
    name: 'a child naming another sequence by ID',
    args: [nested(REFSEQS[1]._id)],
    says: /child feature names reference sequence/,
  },
  {
    name: 'flags ending past the sequence',
    args: [
      '-a',
      'second',
      '-r',
      'ctgB',
      '-t',
      'gene',
      '-s',
      '990',
      '-e',
      '1001',
    ],
    says: BEYOND,
  },
  {
    name: 'flags starting before the sequence',
    args: ['-a', 'second', '-r', 'ctgB', '-t', 'gene', '-s', '0', '-e', '10'],
    says: BEFORE,
  },
  {
    name: 'a JSON feature ending past the sequence',
    args: [JSON.stringify({ ...gene, min: 1, max: 1001 })],
    says: BEYOND,
  },
  {
    name: 'a child in a JSON list ending past the sequence',
    args: [
      JSON.stringify([
        {
          ...gene,
          min: 1,
          max: 9,
          children: [{ min: 1, max: 1001, type: 'mRNA' }],
        },
      ]),
    ],
    says: BEYOND,
  },
  {
    name: 'a sequence ID outside the assembly given by ID',
    args: [
      '-a',
      SECOND,
      '-r',
      REFSEQS[0]._id,
      '-t',
      'gene',
      '-s',
      '1',
      '-e',
      '9',
    ],
    says: ELSEWHERE,
  },
  {
    name: 'a sequence ID outside the assembly given by name',
    args: [
      '-a',
      'second',
      '-r',
      REFSEQS[0]._id,
      '-t',
      'gene',
      '-s',
      '1',
      '-e',
      '9',
    ],
    says: ELSEWHERE,
  },
  {
    name: 'a JSON list mixing sequence IDs of two assemblies',
    args: [
      JSON.stringify([
        { refSeq: REFSEQS[1]._id, min: 1, max: 9, type: 'gene' },
        { refSeq: REFSEQS[0]._id, min: 1, max: 9, type: 'gene' },
      ]),
    ],
    says: ELSEWHERE,
  },
]

void describe('feature add with a child naming its parent sequence', () => {
  for (const named of ['ctgB', 'chrB', REFSEQS[2]._id]) {
    void test(`stores the ID when named ${named}`, TIMEOUT, async () => {
      const change = await add(JSON.parse(nested(named)))

      assert.deepEqual(
        rows(change.addedFeature).map((row) => (row as unknown[])[3]),
        Array.from({ length: 3 }, () => REFSEQS[2]._id),
      )
    })
  }
})

void describe('feature add refuses', () => {
  for (const { name, args, says } of REFUSED) {
    void test(name, TIMEOUT, async () => {
      await assert.rejects(
        Add.run([...args, '--config-file', configFile], oclif),
        says,
      )
      assert.equal(posted.length, 0)
    })
  }

  void test('covers every refusal', () => {
    assert.equal(REFUSED.length, 9)
  })
})

async function copy(refseq: string, start: string, assembly = 'second') {
  await Copy.run(
    [
      `--feature-id=${SOURCE_ID}`,
      `--refseq=${refseq}`,
      `--assembly=${assembly}`,
      `--start=${start}`,
      `--config-file=${configFile}`,
    ],
    oclif,
  )
}

void describe('feature copy', () => {
  void test(
    'copies every descendant to the new location',
    TIMEOUT,
    async () => {
      const target = REFSEQS[2]._id
      await copy('ctgB', '101')

      assert.equal(posted.length, 1)
      const [{ addedFeature, allIds, changedIds, assembly }] = posted
      assert.equal(assembly, SECOND)
      assert.deepEqual(rows(addedFeature), [
        ['gene', 100, 150, target],
        ['mRNA', 100, 140, target],
        ['exon', 110, 120, target],
      ])

      const newIds = ids(addedFeature)
      assert.equal(new Set(newIds).size, 3)
      for (const oldId of [SOURCE_ID, 'mrna', 'exon']) {
        assert.ok(!newIds.includes(oldId), `kept the source ID ${oldId}`)
      }
      assert.deepEqual([...(allIds ?? [])].sort(), [...newIds].sort())
      assert.deepEqual(changedIds, [addedFeature._id])
      for (const [key, child] of Object.entries(addedFeature.children ?? {})) {
        assert.equal(key, child._id)
      }

      const [mrna] = Object.values(addedFeature.children ?? {})
      assert.deepEqual(addedFeature.attributes, { gff_id: ['gene1'] })
      assert.deepEqual(mrna.attributes, { gff_id: ['mrna1'] })
      assert.equal(mrna.strand, -1)
    },
  )

  void test('finds the target sequence by an alias', TIMEOUT, async () => {
    await copy('chrB', '101')

    assert.equal(posted[0].addedFeature.refSeq, REFSEQS[2]._id)
  })

  void test('finds the target assembly by an alias', TIMEOUT, async () => {
    await copy('ctgA', '101', 'other')

    assert.equal(posted[0].addedFeature.refSeq, REFSEQS[1]._id)
  })

  void test('refuses to pass the end of the sequence', TIMEOUT, async () => {
    await assert.rejects(copy('ctgB', '952'), BEYOND)
    assert.equal(posted.length, 0)
  })
})

async function editCoords(...coords: string[]) {
  await EditCoords.run(
    [`--feature-id=${SOURCE_ID}`, ...coords, `--config-file=${configFile}`],
    oclif,
  )
}

const OUTSIDE = [['--end=1001'], ['--start=1002'], ['--start=5', '--end=1001']]

void describe('feature edit-coords', () => {
  void test('sends a coordinate on the sequence', TIMEOUT, async () => {
    await editCoords('--end=1000')

    assert.equal(posted.length, 1)
  })

  for (const coords of OUTSIDE) {
    void test(`refuses ${coords.join(' ')}`, TIMEOUT, async () => {
      await assert.rejects(editCoords(...coords), BEYOND)
      assert.equal(posted.length, 0)
    })
  }

  void test('covers every refusal', () => {
    assert.equal(OUTSIDE.length, 3)
  })
})

const AMBIGUOUS = /more than one assembly/

async function deleteAssembly(name: string) {
  await Delete.run([`--assembly=${name}`, `--config-file=${configFile}`], oclif)
}

void describe('an assembly given by alias', () => {
  void test('is the one a command acts on', TIMEOUT, async () => {
    await deleteAssembly('other')

    assert.deepEqual(
      posted.map((change) => change.assembly),
      [SECOND],
    )
  })

  void test('is refused when two assemblies share it', TIMEOUT, async () => {
    await assert.rejects(deleteAssembly('shared'), AMBIGUOUS)
    assert.equal(posted.length, 0)
  })

  void test('is refused by feature add when shared', TIMEOUT, async () => {
    await assert.rejects(
      add({
        assembly: 'shared',
        refSeq: 'ctgA',
        min: 1,
        max: 9,
        type: 'gene',
      }),
      AMBIGUOUS,
    )
    assert.equal(posted.length, 0)
  })
})
