import { generateCHeader } from "./c-header.ts";
import type { SchemaChange } from "./compatibility.ts";
import { compareSchemas } from "./compatibility.ts";
import { generateNimbleGatt } from "./gatt-nimble.ts";
import { generateZephyrGatt } from "./gatt-zephyr.ts";
import { generateMarkdownDocs } from "./markdown-docs.ts";
import { findFileName, formatDeviceName } from "./names.ts";
import type { SchemaProblem } from "./schema.ts";
import { parseSchema } from "./schema.ts";
import { generateTypeScriptClient } from "./typescript-client.ts";

export type { SchemaChange } from "./compatibility.ts";
export { formatDeviceName } from "./names.ts";
export type { SchemaProblem } from "./schema.ts";

export interface GeneratedFile {
  contents: string;
  language: "c" | "typescript" | "markdown";
  path: string;
}

export interface CompileResult {
  deviceName: string;
  files: GeneratedFile[];
  problems: SchemaProblem[];
  warnings: SchemaProblem[];
}

export interface ChangeReport {
  changes: SchemaChange[];
  problems: SchemaProblem[];
}

export function compileSchema(
  source: string,
  schemaPath: string
): CompileResult {
  const deviceName = formatDeviceName(schemaPath);
  const { schema, problems, warnings } = parseSchema(source, deviceName);
  if (!schema) {
    return { deviceName, files: [], problems, warnings };
  }
  const schemaFileName = findFileName(schemaPath);
  return {
    deviceName,
    problems,
    warnings,
    files: [
      {
        path: `${deviceName}.h`,
        language: "c",
        contents: generateCHeader(schema, schemaFileName),
      },
      {
        path: `${deviceName}_zephyr.c`,
        language: "c",
        contents: generateZephyrGatt(schema, schemaFileName),
      },
      {
        path: `${deviceName}_nimble.c`,
        language: "c",
        contents: generateNimbleGatt(schema, schemaFileName),
      },
      {
        path: `${deviceName}.ts`,
        language: "typescript",
        contents: generateTypeScriptClient(schema, schemaFileName),
      },
      {
        path: `${deviceName}.md`,
        language: "markdown",
        contents: generateMarkdownDocs(schema, schemaFileName),
      },
    ],
  };
}

// Compares the schema that shipped with the one about to ship, under the same device name
export function findSchemaChanges(
  shippedSource: string,
  currentSource: string,
  schemaPath: string
): ChangeReport {
  const deviceName = formatDeviceName(schemaPath);
  const shipped = parseSchema(shippedSource, deviceName);
  if (!shipped.schema) {
    return {
      changes: [],
      problems: shipped.problems.map((problem) => ({
        ...problem,
        message: `In the shipped schema: ${problem.message}`,
      })),
    };
  }
  const current = parseSchema(currentSource, deviceName);
  if (!current.schema) {
    return { changes: [], problems: current.problems };
  }
  return {
    changes: compareSchemas(shipped.schema, current.schema),
    problems: [],
  };
}
