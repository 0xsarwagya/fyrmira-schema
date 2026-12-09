import type { ErrorCode, Node, YAMLMap } from "yaml";
import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import type { Fields, ReportProblem } from "./characteristic-reader.ts";
import {
  isFields,
  isName,
  readCharacteristic,
  readUuid,
  reportUnknownFields,
} from "./characteristic-reader.ts";
import { formatUuid, toCamelCase, toPascalCase } from "./names.ts";
import {
  formatBluetoothUuid,
  STANDARD_SERVICES,
} from "./standard-characteristics.ts";
import type {
  Characteristic,
  DeviceSchema,
  FirmwareUpdate,
  Service,
} from "./value-types.ts";
import {
  DEFAULT_NOTIFICATION_LENGTH,
  findMaxByteLength,
  isPushed,
} from "./value-types.ts";

export interface SchemaProblem {
  line: number;
  message: string;
}

export interface ParsedSchema {
  problems: SchemaProblem[];
  schema?: DeviceSchema;
  warnings: SchemaProblem[];
}

export const FIRMWARE_UPDATE_KEY = "dfu";
export const SERVICE_KEY = "service";
export const SUPPORTED_FIRMWARE_UPDATE: FirmwareUpdate = {
  transport: "mcumgr",
  bootloader: "mcuboot",
};
const EXAMPLE_LINE = 'battery: { type: u8, unit: "%", access: [read, notify] }';

const YAML_ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  DUPLICATE_KEY:
    "This name is already used above. Give each characteristic its own name",
};

function readFirmwareUpdate(
  fields: Fields,
  report: ReportProblem
): FirmwareUpdate {
  reportUnknownFields(
    FIRMWARE_UPDATE_KEY,
    fields,
    ["transport", "bootloader"],
    report
  );
  const { transport, bootloader } = SUPPORTED_FIRMWARE_UPDATE;
  if (fields.transport !== transport) {
    report(
      `${FIRMWARE_UPDATE_KEY} needs transport: ${transport}, the transport the compiler supports`
    );
  }
  if (fields.bootloader !== bootloader) {
    report(
      `${FIRMWARE_UPDATE_KEY} needs bootloader: ${bootloader}, the bootloader the compiler supports`
    );
  }
  return { transport, bootloader };
}

function readServiceUuid(fields: Fields, report: ReportProblem) {
  reportUnknownFields(SERVICE_KEY, fields, ["uuid"], report);
  if (fields.uuid !== undefined) {
    return readUuid(SERVICE_KEY, fields.uuid, report);
  }
  report(
    `${SERVICE_KEY} needs a uuid, such as service: { uuid: "6e400001-b5a3-f393-e0a9-e50e24dcca9e" }`
  );
}

function listServices(
  characteristics: Characteristic[],
  deviceName: string,
  customServiceUuid: string
): Service[] {
  const serviceNames = [
    ...new Set(
      characteristics.map((characteristic) => characteristic.serviceName)
    ),
  ];
  return serviceNames
    .map((name) => {
      const standardService = STANDARD_SERVICES.get(name);
      return standardService
        ? {
            name,
            title: standardService.title,
            uuid: formatBluetoothUuid(standardService.shortUuid),
            shortUuid: standardService.shortUuid,
          }
        : { name, title: toPascalCase(deviceName), uuid: customServiceUuid };
    })
    .sort(
      (first, second) =>
        Number(first.name !== deviceName) - Number(second.name !== deviceName)
    );
}

function findReusedUuids(
  characteristics: Characteristic[],
  serviceUuid: string
): SchemaProblem[] {
  const keysByUuid = new Map<string, string>();
  return characteristics.flatMap((characteristic) => {
    const earlierKey =
      characteristic.uuid === serviceUuid
        ? SERVICE_KEY
        : keysByUuid.get(characteristic.uuid);
    keysByUuid.set(characteristic.uuid, characteristic.key);
    if (!earlierKey) {
      return [];
    }
    const message = characteristic.standard
      ? `${characteristic.key} and ${earlierKey} are both the SIG's ${characteristic.standard.title}; a device has one of each`
      : `${characteristic.key} has the same UUID as ${earlierKey}; give each its own`;
    return [{ line: characteristic.line, message }];
  });
}

function warnAboutLongNotifications(
  characteristics: Characteristic[]
): SchemaProblem[] {
  return characteristics
    .filter(
      (characteristic) =>
        isPushed(characteristic) &&
        findMaxByteLength(characteristic) > DEFAULT_NOTIFICATION_LENGTH
    )
    .map((characteristic) => ({
      line: characteristic.line,
      message: `${characteristic.key} can be ${findMaxByteLength(characteristic)} bytes, but a notification carries ${DEFAULT_NOTIFICATION_LENGTH} until the app asks for a bigger MTU`,
    }));
}

interface SchemaEntries {
  characteristics: Characteristic[];
  firmwareUpdate?: FirmwareUpdate;
  problems: SchemaProblem[];
  serviceUuid: string;
}

interface SchemaEntry {
  fields: unknown;
  key: string;
  line: number;
  report: ReportProblem;
}

type FindLine = (node: Node | null | undefined) => number;

type ReadReservedEntry = (
  fields: Fields,
  report: ReportProblem,
  entries: SchemaEntries
) => void;

const RESERVED_ENTRY_READERS = new Map<string, ReadReservedEntry>([
  [
    FIRMWARE_UPDATE_KEY,
    (fields, report, entries) => {
      entries.firmwareUpdate = readFirmwareUpdate(fields, report);
    },
  ],
  [
    SERVICE_KEY,
    (fields, report, entries) => {
      entries.serviceUuid =
        readServiceUuid(fields, report) ?? entries.serviceUuid;
    },
  ],
]);

function failWith(problems: SchemaProblem[]): ParsedSchema {
  return { problems, warnings: [] };
}

function isEmptyDocument(root: unknown) {
  return (
    !root || (isScalar(root) && (root.value === null || root.value === ""))
  );
}

function reportClientNameClash(
  key: string,
  keysByClientName: Map<string, string>,
  report: ReportProblem
) {
  const clientName = toCamelCase(key);
  const clashingKey = keysByClientName.get(clientName);
  if (clashingKey) {
    report(
      `${key} and ${clashingKey} are both ${clientName} in TypeScript; rename one`
    );
  }
  keysByClientName.set(clientName, key);
}

function readEntry(
  entry: SchemaEntry,
  entries: SchemaEntries,
  keysByClientName: Map<string, string>,
  deviceName: string
) {
  const { key, fields, line, report } = entry;
  if (!isName(key)) {
    report(
      `"${key}" must be lower snake_case, starting with a letter, such as battery_level`
    );
    return;
  }
  if (!isFields(fields)) {
    report(
      `${key} needs its fields in braces, such as ${key}: { type: u8, access: [read] }`
    );
    return;
  }
  const readReservedEntry = RESERVED_ENTRY_READERS.get(key);
  if (readReservedEntry) {
    readReservedEntry(fields, report, entries);
    return;
  }
  reportClientNameClash(key, keysByClientName, report);
  const characteristic = readCharacteristic(
    key,
    fields,
    line,
    deviceName,
    report
  );
  if (characteristic) {
    entries.characteristics.push(characteristic);
  }
}

function readEntries(
  root: YAMLMap,
  values: Record<string, unknown>,
  deviceName: string,
  findLine: FindLine
): SchemaEntries {
  const entries: SchemaEntries = {
    characteristics: [],
    serviceUuid: formatUuid(deviceName),
    problems: [],
  };
  const keysByClientName = new Map<string, string>();
  for (const pair of root.items) {
    const line = findLine(pair.key as Node);
    const key = isScalar(pair.key) ? String(pair.key.value) : "";
    const report = (message: string) =>
      entries.problems.push({ line, message });
    readEntry(
      { key, fields: values[key], line, report },
      entries,
      keysByClientName,
      deviceName
    );
  }
  entries.problems.push(
    ...findReusedUuids(entries.characteristics, entries.serviceUuid)
  );
  return entries;
}

export function parseSchema(source: string, deviceName: string): ParsedSchema {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { lineCounter, prettyErrors: false });
  const findLine: FindLine = (node) =>
    node?.range ? lineCounter.linePos(node.range[0]).line : 1;

  if (document.errors.length > 0) {
    return failWith(
      document.errors.map((error) => ({
        line: lineCounter.linePos(error.pos[0]).line,
        message: YAML_ERROR_MESSAGES[error.code] ?? error.message,
      }))
    );
  }
  const root = document.contents;
  if (isEmptyDocument(root)) {
    return failWith([
      {
        line: 1,
        message: `The schema is empty. Add a characteristic, such as ${EXAMPLE_LINE}`,
      },
    ]);
  }
  if (!isMap(root)) {
    return failWith([
      {
        line: findLine(root),
        message: `Write one characteristic per line, such as ${EXAMPLE_LINE}`,
      },
    ]);
  }

  const values = document.toJS() as Record<string, unknown>;
  const { characteristics, firmwareUpdate, serviceUuid, problems } =
    readEntries(root, values, deviceName, findLine);
  if (problems.length > 0) {
    return failWith(problems.sort((first, second) => first.line - second.line));
  }
  return {
    schema: {
      deviceName,
      services: listServices(characteristics, deviceName, serviceUuid),
      characteristics,
      firmwareUpdate,
    },
    problems,
    warnings: warnAboutLongNotifications(characteristics),
  };
}
