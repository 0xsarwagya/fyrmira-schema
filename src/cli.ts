#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { SchemaProblem } from "./index.ts";
import { compileSchema, findSchemaChanges } from "./index.ts";
import { createJsonSchema } from "./json-schema.ts";

const USAGE = [
  "Usage: fyrmira-schema <schema.yaml> [--out <folder>]",
  "       fyrmira-schema check <shipped.yaml> <schema.yaml>",
  "       fyrmira-schema json-schema",
  "",
  "The first writes the C header, Zephyr and NimBLE GATT tables, the TypeScript client and the docs to the folder (default: gen).",
  "check lists what changed since the shipped schema, and exits 1 if a change breaks apps or firmware in the field.",
  "json-schema prints the JSON Schema an editor uses to check and complete a schema as you type.",
].join("\n");
const USAGE_ERROR_EXIT_CODE = 2;
const CHECK_COMMAND = "check";
const JSON_SCHEMA_COMMAND = "json-schema";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", default: "gen" },
    help: { type: "boolean", short: "h" },
  },
});

function exitWithUsage(exitCode: number): never {
  (exitCode === 0 ? console.log : console.error)(USAGE);
  process.exit(exitCode);
}

async function readSchema(schemaPath: string) {
  try {
    return await readFile(schemaPath, "utf8");
  } catch (error) {
    console.error(`Can't read ${schemaPath}: ${(error as Error).message}`);
    process.exit(1);
  }
}

function printProblems(
  schemaPath: string,
  problems: SchemaProblem[],
  label = ""
) {
  for (const problem of problems) {
    console.error(`${schemaPath}:${problem.line}: ${label}${problem.message}`);
  }
}

async function compileToFolder(schemaPath: string, outputFolder: string) {
  const { files, problems, warnings } = compileSchema(
    await readSchema(schemaPath),
    schemaPath
  );
  printProblems(schemaPath, problems);
  printProblems(schemaPath, warnings, "warning: ");
  if (problems.length > 0) {
    process.exit(1);
  }
  await mkdir(outputFolder, { recursive: true });
  const outputPaths = files.map((file) => join(outputFolder, file.path));
  await Promise.all(
    files.map((file, index) => writeFile(outputPaths[index], file.contents))
  );
  for (const outputPath of outputPaths) {
    console.log(`Wrote ${outputPath}`);
  }
}

async function checkChanges(shippedPath: string, schemaPath: string) {
  const { changes, problems } = findSchemaChanges(
    await readSchema(shippedPath),
    await readSchema(schemaPath),
    schemaPath
  );
  printProblems(schemaPath, problems);
  if (problems.length > 0) {
    process.exit(1);
  }
  for (const change of changes) {
    console.log(
      `${change.isBreaking ? "breaking" : "compatible"}: ${change.message}`
    );
  }
  if (changes.length === 0) {
    console.log("No changes to the Bluetooth interface.");
  }
  if (changes.some((change) => change.isBreaking)) {
    process.exit(1);
  }
}

if (values.help) {
  exitWithUsage(0);
}
const [command, ...commandArguments] = positionals;
if (command === CHECK_COMMAND) {
  const [shippedPath, schemaPath] = commandArguments;
  if (!(shippedPath && schemaPath)) {
    exitWithUsage(USAGE_ERROR_EXIT_CODE);
  }
  await checkChanges(shippedPath, schemaPath);
} else if (command === JSON_SCHEMA_COMMAND) {
  console.log(JSON.stringify(createJsonSchema(), null, 2));
} else if (command) {
  await compileToFolder(command, values.out);
} else {
  exitWithUsage(USAGE_ERROR_EXIT_CODE);
}
