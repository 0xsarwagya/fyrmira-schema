import { generateCHeader } from './c-header.ts'
import { compareSchemas, type SchemaChange } from './compatibility.ts'
import { generateMarkdownDocs } from './markdown-docs.ts'
import { formatDeviceName } from './names.ts'
import { parseSchema, type SchemaProblem } from './schema.ts'
import { generateTypeScriptClient } from './typescript-client.ts'

export type { SchemaChange, SchemaProblem }

export type GeneratedFile = { path: string; language: 'c' | 'typescript' | 'markdown'; contents: string }

export type CompileResult = { deviceName: string; files: GeneratedFile[]; problems: SchemaProblem[]; warnings: SchemaProblem[] }

export type ChangeReport = { changes: SchemaChange[]; problems: SchemaProblem[] }

export { formatDeviceName }

export function compileSchema(source: string, schemaPath: string): CompileResult {
  const deviceName = formatDeviceName(schemaPath)
  const { schema, problems, warnings } = parseSchema(source, deviceName)
  if (!schema) return { deviceName, files: [], problems, warnings }
  const schemaFileName = schemaPath.split(/[\\/]/).pop()!
  return {
    deviceName,
    problems,
    warnings,
    files: [
      { path: `${deviceName}.h`, language: 'c', contents: generateCHeader(schema, schemaFileName) },
      { path: `${deviceName}.ts`, language: 'typescript', contents: generateTypeScriptClient(schema, schemaFileName) },
      { path: `${deviceName}.md`, language: 'markdown', contents: generateMarkdownDocs(schema, schemaFileName) },
    ],
  }
}

// Compares the schema that shipped with the one about to ship, under the same device name
export function findSchemaChanges(shippedSource: string, currentSource: string, schemaPath: string): ChangeReport {
  const deviceName = formatDeviceName(schemaPath)
  const shipped = parseSchema(shippedSource, deviceName)
  if (!shipped.schema) return { changes: [], problems: shipped.problems.map((problem) => ({ ...problem, message: `In the shipped schema: ${problem.message}` })) }
  const current = parseSchema(currentSource, deviceName)
  if (!current.schema) return { changes: [], problems: current.problems }
  return { changes: compareSchemas(shipped.schema, current.schema), problems: [] }
}
