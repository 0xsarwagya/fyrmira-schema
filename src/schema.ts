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
import { MEASUREMENT_APPLICATIONS } from "./descriptors.ts";
import { formatUuid, toCamelCase, toPascalCase } from "./names.ts";
import {
  ENVIRONMENTAL_SENSING,
  formatBluetoothUuid,
  STANDARD_CHARACTERISTICS,
  STANDARD_SERVICES,
} from "./standard-characteristics.ts";
import type {
  Characteristic,
  DeviceSchema,
  FirmwareUpdate,
  LimitedNumber,
  Service,
} from "./value-types.ts";
import {
  DEFAULT_NOTIFICATION_LENGTH,
  describeScaledNumber,
  findMaxByteLength,
  findTypeRangeInUnit,
  isPushed,
  isWritable,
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
export const SERVICES_KEY = "services";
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

// An extra service's UUID seed has a slash, which no characteristic name has
function formatServiceUuid(deviceName: string, serviceName: string) {
  return serviceName === deviceName
    ? formatUuid(deviceName)
    : formatUuid(`${deviceName}/${serviceName}`);
}

function describeService(
  name: string,
  deviceName: string,
  serviceUuids: Map<string, string>
): Service {
  const standardService = STANDARD_SERVICES.get(name);
  if (standardService) {
    return {
      name,
      title: standardService.title,
      uuid: formatBluetoothUuid(standardService.shortUuid),
      shortUuid: standardService.shortUuid,
    };
  }
  return {
    name,
    title: toPascalCase(name),
    uuid: serviceUuids.get(name) ?? formatServiceUuid(deviceName, name),
  };
}

// The device's own service first, then its other services, then the SIG's
function listServices(
  characteristics: Characteristic[],
  deviceName: string,
  serviceUuids: Map<string, string>
): Service[] {
  const serviceNames = [
    ...new Set(
      characteristics.map((characteristic) => characteristic.serviceName)
    ),
  ];
  const rank = (name: string) => {
    if (name === deviceName) {
      return 0;
    }
    return STANDARD_SERVICES.has(name) ? 2 : 1;
  };
  return serviceNames
    .sort((first, second) => rank(first) - rank(second))
    .map((name) => describeService(name, deviceName, serviceUuids));
}

function findReusedUuids(
  characteristics: Characteristic[],
  serviceUuids: Map<string, string>
): SchemaProblem[] {
  const keysByUuid = new Map(
    [...serviceUuids].map(([name, uuid]) => [uuid, `the ${name} service`])
  );
  return characteristics
    .filter((characteristic) => !characteristic.standard)
    .flatMap((characteristic) => {
      const earlierKey = keysByUuid.get(characteristic.uuid);
      keysByUuid.set(characteristic.uuid, characteristic.key);
      return earlierKey
        ? [
            {
              line: characteristic.line,
              message: `${characteristic.key} has the same UUID as ${earlierKey}; give each its own`,
            },
          ]
        : [];
    });
}

const SUGGESTED_APPLICATIONS = [
  "outdoor",
  "indoor",
  ...MEASUREMENT_APPLICATIONS.filter(
    (application) => application !== "unspecified"
  ),
];

function findUnusedApplication(instances: Characteristic[]) {
  const usedApplications = new Set(
    instances.map((instance) => instance.measurement?.application)
  );
  return SUGGESTED_APPLICATIONS.find(
    (application) => !usedApplications.has(application)
  );
}

function describeRepeatedStandard(
  characteristic: Characteristic,
  earlierInstances: Characteristic[]
) {
  const [first] = earlierInstances;
  const title = characteristic.standard?.title;
  if (characteristic.serviceName !== ENVIRONMENTAL_SENSING) {
    return `${characteristic.key} and ${first.key} are both the SIG's ${title}; a device has one of each`;
  }
  const instances = [...earlierInstances, characteristic];
  const unmeasured = instances.find((instance) => !instance.measurement);
  if (unmeasured) {
    return `${characteristic.key} and ${first.key} are both the SIG's ${title}, so ${unmeasured.key} needs a measurement that tells them apart, such as measurement: { application: ${findUnusedApplication(instances)} }`;
  }
  const twin = earlierInstances.find(
    (instance) =>
      JSON.stringify(instance.measurement) ===
      JSON.stringify(characteristic.measurement)
  );
  return twin
    ? `${characteristic.key} has the same measurement as ${twin.key}; change its application or sampling so apps can tell them apart`
    : undefined;
}

// Only Environmental Sensing repeats a SIG characteristic, each with its own measurement
function findRepeatedStandards(
  characteristics: Characteristic[]
): SchemaProblem[] {
  const instancesByAddress = new Map<string, Characteristic[]>();
  return characteristics.flatMap((characteristic) => {
    if (!characteristic.standard) {
      return [];
    }
    const address = `${characteristic.serviceName} ${characteristic.uuid}`;
    const earlierInstances = instancesByAddress.get(address) ?? [];
    instancesByAddress.set(address, [...earlierInstances, characteristic]);
    const message =
      earlierInstances.length > 0 &&
      describeRepeatedStandard(characteristic, earlierInstances);
    return message ? [{ line: characteristic.line, message }] : [];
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

// A custom value named and measured like a SIG one is usually the same reading twice
function warnAboutSigLookalikes(
  characteristics: Characteristic[]
): SchemaProblem[] {
  return characteristics.flatMap((characteristic) => {
    if (characteristic.standard || characteristic.kind !== "number") {
      return [];
    }
    const words = characteristic.key.split("_");
    const lookalike = [...STANDARD_CHARACTERISTICS].find(
      ([candidateName, candidate]) =>
        candidate.value.kind === "number" &&
        candidate.value.unit === characteristic.unit &&
        words.includes(candidateName.split("_")[0])
    );
    if (!lookalike) {
      return [];
    }
    const [standardName, definition] = lookalike;
    return [
      {
        line: characteristic.line,
        message: `${characteristic.key} looks like the SIG's ${definition.title}; if it is the same reading, use standard: ${standardName} so any Bluetooth app can read it`,
      },
    ];
  });
}

function describeOpenRange(name: string, value: LimitedNumber) {
  const missingLimits = [
    value.minimum === undefined && "min",
    value.maximum === undefined && "max",
  ].filter((limit) => typeof limit === "string");
  if (missingLimits.length === 0) {
    return [];
  }
  const typeRange = findTypeRangeInUnit(value);
  return [
    `${name} has no ${missingLimits.join(" or ")}, so the app can write anything a ${describeScaledNumber(value)} holds (${typeRange.minimum} to ${typeRange.maximum}); set ${missingLimits.join(" and ")} to what the firmware accepts`,
  ];
}

function listOpenRanges(characteristic: Characteristic) {
  if (characteristic.kind === "number" || characteristic.kind === "array") {
    return describeOpenRange(characteristic.key, characteristic);
  }
  if (characteristic.kind !== "struct") {
    return [];
  }
  return characteristic.fields.flatMap((field) =>
    field.kind === "number"
      ? describeOpenRange(`${characteristic.key}.${field.name}`, field)
      : []
  );
}

// A type's range is what it can store, not what the device should accept
function warnAboutOpenRanges(
  characteristics: Characteristic[]
): SchemaProblem[] {
  return characteristics.filter(isWritable).flatMap((characteristic) =>
    listOpenRanges(characteristic).map((message) => ({
      line: characteristic.line,
      message,
    }))
  );
}

interface SchemaEntries {
  characteristics: Characteristic[];
  firmwareUpdate?: FirmwareUpdate;
  problems: SchemaProblem[];
  serviceLines: Map<string, number>;
  serviceUuids: Map<string, string>;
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
  entries: SchemaEntries,
  line: number,
  deviceName: string
) => void;

function readServices(
  fields: Fields,
  report: ReportProblem,
  entries: SchemaEntries,
  line: number
) {
  for (const [name, serviceFields] of Object.entries(fields)) {
    if (!isName(name)) {
      report(
        `${SERVICES_KEY}.${name} must be lower snake_case, such as settings`
      );
      continue;
    }
    if (!isFields(serviceFields)) {
      report(
        `${SERVICES_KEY}.${name} needs its uuid in braces, such as ${name}: { uuid: "6e400001-b5a3-f393-e0a9-e50e24dcca9e" }`
      );
      continue;
    }
    reportUnknownFields(
      `${SERVICES_KEY}.${name}`,
      serviceFields,
      ["uuid"],
      report
    );
    entries.serviceUuids.set(
      name,
      readUuid(`${SERVICES_KEY}.${name}`, serviceFields.uuid, report)
    );
    entries.serviceLines.set(name, line);
  }
}

const RESERVED_ENTRY_READERS = new Map<string, ReadReservedEntry>([
  [
    FIRMWARE_UPDATE_KEY,
    (fields, report, entries) => {
      entries.firmwareUpdate = readFirmwareUpdate(fields, report);
    },
  ],
  [
    SERVICE_KEY,
    (fields, report, entries, line, deviceName) => {
      const uuid = readServiceUuid(fields, report);
      if (uuid) {
        entries.serviceUuids.set(deviceName, uuid);
        entries.serviceLines.set(deviceName, line);
      }
    },
  ],
  [SERVICES_KEY, readServices],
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
    readReservedEntry(fields, report, entries, line, deviceName);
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
    serviceUuids: new Map(),
    serviceLines: new Map(),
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
    ...findUnusedServices(entries),
    ...findReusedUuids(
      entries.characteristics,
      listServiceUuids(entries, deviceName)
    ),
    ...findRepeatedStandards(entries.characteristics)
  );
  return entries;
}

function findUnusedServices(entries: SchemaEntries): SchemaProblem[] {
  const usedNames = new Set(
    entries.characteristics.map((characteristic) => characteristic.serviceName)
  );
  return [...entries.serviceLines]
    .filter(([name]) => !usedNames.has(name))
    .map(([name, line]) => ({
      line,
      message: `The ${name} service has no characteristics; add service: ${name} to one or remove the service`,
    }));
}

// Every custom service's UUID, given or generated, so none is reused
function listServiceUuids(entries: SchemaEntries, deviceName: string) {
  const customNames = new Set([
    deviceName,
    ...entries.characteristics
      .map((characteristic) => characteristic.serviceName)
      .filter((name) => !STANDARD_SERVICES.has(name)),
  ]);
  return new Map(
    [...customNames].map((name) => [
      name,
      entries.serviceUuids.get(name) ?? formatServiceUuid(deviceName, name),
    ])
  );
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
  const { characteristics, firmwareUpdate, serviceUuids, problems } =
    readEntries(root, values, deviceName, findLine);
  if (problems.length > 0) {
    return failWith(problems.sort((first, second) => first.line - second.line));
  }
  const warnings = [
    ...warnAboutLongNotifications(characteristics),
    ...warnAboutSigLookalikes(characteristics),
    ...warnAboutOpenRanges(characteristics),
  ];
  return {
    schema: {
      deviceName,
      services: listServices(characteristics, deviceName, serviceUuids),
      characteristics,
      firmwareUpdate,
    },
    problems,
    warnings: warnings.sort((first, second) => first.line - second.line),
  };
}
