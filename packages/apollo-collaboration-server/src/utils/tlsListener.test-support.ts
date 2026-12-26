/**
 * Certificates for the TLS specs, made with the openssl command line in a
 * directory of their own. Call `remove` in `afterAll`.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { removeTempDir } from './removeTempDir.test-support.js'

export interface CertificateFiles {
  cert: string
  key: string
}

const REQUEST_CONFIG = '[req]\ndistinguished_name = dn\n[dn]\n'

export class TestCertificates {
  private readonly directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'apollo-tls-'),
  )

  /** Write a file beside the certificates and return its path. */
  file(name: string, content: string): string {
    const filePath = path.join(this.directory, name)
    fs.writeFileSync(filePath, content)
    return filePath
  }

  /** A certificate authority of its own. */
  authority(name: string): CertificateFiles {
    return this.create(name, ['-addext', 'basicConstraints=critical,CA:TRUE'])
  }

  /** A certificate for `dnsName`, usable as server and as client. */
  leaf(
    name: string,
    authority: CertificateFiles,
    dnsName: string,
  ): CertificateFiles {
    return this.create(name, [
      '-CA',
      authority.cert,
      '-CAkey',
      authority.key,
      '-addext',
      'basicConstraints=CA:FALSE',
      '-addext',
      `subjectAltName=DNS:${dnsName}`,
      '-addext',
      'extendedKeyUsage=serverAuth,clientAuth',
    ])
  }

  remove() {
    removeTempDir(this.directory)
  }

  private create(name: string, extra: string[]): CertificateFiles {
    const files = {
      cert: path.join(this.directory, `${name}.crt`),
      key: path.join(this.directory, `${name}.key`),
    }
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-config',
        this.file('request.cnf', REQUEST_CONFIG),
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-noenc',
        '-days',
        '2',
        '-subj',
        `/CN=${name}`,
        '-keyout',
        files.key,
        '-out',
        files.cert,
        ...extra,
      ],
      { stdio: 'pipe' },
    )
    return files
  }
}
