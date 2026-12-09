#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { compileSchema } from './index.ts'

const USAGE = 'Usage: fyrmira-schema <schema.yaml> [--out <folder>]\nWrites the C header, the TypeScript client and the docs to the folder (default: gen).'
const USAGE_ERROR_EXIT_CODE = 2

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string', default: 'gen' }, help: { type: 'boolean', short: 'h' } },
})
const [schemaPath] = positionals

if (values.help) {
  console.log(USAGE)
  process.exit(0)
}
if (!schemaPath) {
  console.error(USAGE)
  process.exit(USAGE_ERROR_EXIT_CODE)
}

let source: string
try {
  source = await readFile(schemaPath, 'utf8')
} catch (error) {
  console.error(`Can't read ${schemaPath}: ${(error as Error).message}`)
  process.exit(1)
}

const { files, problems } = compileSchema(source, schemaPath)
for (const problem of problems) console.error(`${schemaPath}:${problem.line}: ${problem.message}`)
if (problems.length > 0) process.exit(1)

await mkdir(values.out, { recursive: true })
for (const file of files) {
  const outputPath = join(values.out, file.path)
  await writeFile(outputPath, file.contents)
  console.log(`Wrote ${outputPath}`)
}
