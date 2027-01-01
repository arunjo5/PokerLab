import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('locks the Prisma CLI and client to one version, so that tsc can check Bytes columns', () => {
  const { packages } = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'))
  expect(packages['node_modules/@prisma/client'].version).toBe(packages['node_modules/prisma'].version)
})
