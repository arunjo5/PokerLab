import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const files = readdirSync(new URL('.', import.meta.url), { recursive: true }).map(String)
  .filter(f => f.endsWith('.ts') && !f.includes('.test.'))
const find = (text: string, pattern: RegExp) => Array.from(text.matchAll(pattern), m => m[1])

it.each(['README.md', 'setup.md'])('%s names every environment variable the code reads', doc => {
  const used = new Set(files.flatMap(f => find(read(f), /process\.env\.([A-Z_]+)/g)))
  used.delete('NODE_ENV')
  const text = read('../' + doc)
  expect(Array.from(used).filter(name => !text.includes(name + '='))).toEqual([])
})

it('README.md lists every API method', () => {
  const routes = files.filter(f => /^app\/api\/.*route\.ts$/.test(f) && !f.includes('nextauth'))
    .flatMap(f => find(read(f), /export async function ([A-Z]+)/g).map(method => method + ' ' + f.slice(3, -9)))
  const listed = find(read('../README.md'), /`((?:GET|POST|PATCH|DELETE) \/api\/[^`?]+)/g)
  expect(routes.filter(route => !listed.includes(route))).toEqual([])
})

it('README.md lists every file in src/lib', () => {
  const listed = find(read('../README.md'), /── (\w+\.ts) /g)
  expect(files.filter(f => f.startsWith('lib/') && !listed.includes(f.slice(4)))).toEqual([])
})
