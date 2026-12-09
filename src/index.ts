import { generateCHeader } from './c-header.ts'
import { generateMarkdownDocs } from './markdown-docs.ts'
import { formatDeviceName } from './names.ts'
import { parseSchema, type SchemaProblem } from './schema.ts'
import { generateTypeScriptClient } from './typescript-client.ts'

export type { SchemaProblem }

export type GeneratedFile = { path: string; language: 'c' | 'typescript' | 'markdown'; contents: string }

export type CompileResult = { deviceName: string; files: GeneratedFile[]; problems: SchemaProblem[] }

export { formatDeviceName }

export function compileSchema(source: string, schemaPath: string): CompileResult {
  const deviceName = formatDeviceName(schemaPath)
  const { schema, problems } = parseSchema(source, deviceName)
  if (!schema) return { deviceName, files: [], problems }
  const schemaFileName = schemaPath.split(/[\\/]/).pop()!
  return {
    deviceName,
    problems,
    files: [
      { path: `${deviceName}.h`, language: 'c', contents: generateCHeader(schema, schemaFileName) },
      { path: `${deviceName}.ts`, language: 'typescript', contents: generateTypeScriptClient(schema, schemaFileName) },
      { path: `${deviceName}.md`, language: 'markdown', contents: generateMarkdownDocs(schema, schemaFileName) },
    ],
  }
}
