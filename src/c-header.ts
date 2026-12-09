import { nameRawValue, nameStructMember } from "./names.ts";
import type {
  Characteristic,
  DeviceSchema,
  NumberCharacteristic,
  Service,
  StructField,
} from "./value-types.ts";
import {
  convertToRaw,
  describeType,
  findStructByteLength,
  formatShortUuid,
  isPushed,
  isWritable,
  NUMBER_TYPES,
} from "./value-types.ts";

type ValueCharacteristic = Exclude<Characteristic, { kind: "command" }>;

const FRACTION_OR_EXPONENT_PATTERN = /[.e]/u;
const STRUCT_LAYOUT_NOTE =
  "/* Structs are packed and little-endian on the wire, the way nRF52 and ESP32 store them */";

function formatTypeName(characteristic: Characteristic, deviceName: string) {
  return `${deviceName}_${characteristic.key}`;
}

function formatCParameter(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  const parameterName = nameRawValue(characteristic);
  if (characteristic.kind === "text") {
    return `const char *${parameterName}`;
  }
  if (characteristic.kind === "bool") {
    return `bool ${parameterName}`;
  }
  if (characteristic.kind === "enum") {
    return `enum ${formatTypeName(characteristic, deviceName)} ${parameterName}`;
  }
  if (characteristic.kind === "struct") {
    return `const struct ${formatTypeName(characteristic, deviceName)} *${parameterName}`;
  }
  return `${NUMBER_TYPES[characteristic.type].cType} ${parameterName}`;
}

function formatCNumber(
  characteristic: NumberCharacteristic,
  valueInUnit: number
) {
  const rawValue = convertToRaw(valueInUnit, characteristic);
  if (NUMBER_TYPES[characteristic.type].isInteger) {
    return String(rawValue);
  }
  const literal = String(rawValue);
  return FRACTION_OR_EXPONENT_PATTERN.test(literal)
    ? `${literal}f`
    : `${literal}.0f`;
}

function declareStructMember(field: StructField) {
  const memberName = nameStructMember(field.name);
  if (field.kind === "bool") {
    return `\tbool ${memberName};`;
  }
  const unitNote = [field.scale !== 1 && `× ${field.scale}`, field.unit]
    .filter(Boolean)
    .join(" ");
  return `\t${NUMBER_TYPES[field.type].cType} ${memberName};${unitNote ? ` /* ${unitNote} */` : ""}`;
}

function declareType(characteristic: Characteristic, deviceName: string) {
  const typeName = formatTypeName(characteristic, deviceName);
  if (characteristic.kind === "enum") {
    return [
      `enum ${typeName} {`,
      ...characteristic.values.map(
        (value, index) =>
          `\t${`${typeName}_${value}`.toUpperCase()} = ${index},`
      ),
      "};",
    ];
  }
  if (characteristic.kind !== "struct") {
    return [];
  }
  const byteLength = findStructByteLength(characteristic.fields);
  return [
    `struct ${typeName} {`,
    ...characteristic.fields.map(declareStructMember),
    "} __attribute__((packed));",
    `_Static_assert(sizeof(struct ${typeName}) == ${byteLength}, "struct ${typeName} must match its ${byteLength} bytes on the wire");`,
  ];
}

function declareLimits(characteristic: Characteristic, macroPrefix: string) {
  if (characteristic.kind === "text") {
    return [`#define ${macroPrefix}_MAX_LENGTH ${characteristic.maxLength}`];
  }
  if (characteristic.kind !== "number") {
    return [];
  }
  return [
    characteristic.minimum !== undefined &&
      `#define ${macroPrefix}_MIN ${formatCNumber(characteristic, characteristic.minimum)}`,
    characteristic.maximum !== undefined &&
      `#define ${macroPrefix}_MAX ${formatCNumber(characteristic, characteristic.maximum)}`,
  ].filter((line) => typeof line === "string");
}

function declareUuid(characteristic: Characteristic, macroPrefix: string) {
  return [
    `#define ${macroPrefix}_UUID "${characteristic.uuid}"`,
    ...(characteristic.standard
      ? [
          `#define ${macroPrefix}_UUID16 ${formatShortUuid(characteristic.standard.shortUuid)}`,
        ]
      : []),
    ...(characteristic.security === "none"
      ? []
      : [
          `#define ${macroPrefix}_SECURITY_${characteristic.security.toUpperCase()} 1`,
        ]),
  ];
}

function declareFunctions(characteristic: Characteristic, deviceName: string) {
  const { key, access } = characteristic;
  if (characteristic.kind === "command") {
    return [`void ${deviceName}_on_${key}(void);`];
  }
  const parameter = formatCParameter(characteristic, deviceName);
  return [
    access.includes("notify") &&
      `int ${deviceName}_${key}_notify(${parameter});`,
    access.includes("indicate") &&
      `int ${deviceName}_${key}_indicate(${parameter});`,
    access.includes("read") &&
      !isPushed(characteristic) &&
      `void ${deviceName}_${key}_set(${parameter});`,
    isWritable(characteristic) &&
      `void ${deviceName}_on_${key}_write(${parameter});`,
  ].filter((line) => typeof line === "string");
}

function describeCharacteristic(characteristic: Characteristic) {
  const { key, standard, access, security } = characteristic;
  return [
    key,
    standard && `${standard.title} (${formatShortUuid(standard.shortUuid)})`,
    describeType(characteristic),
    access.join(", "),
    security !== "none" && security,
  ]
    .filter(Boolean)
    .join(" · ");
}

function declareCharacteristic(
  characteristic: Characteristic,
  deviceName: string
) {
  const macroPrefix = `${deviceName}_${characteristic.key}`.toUpperCase();
  return [
    `/* ${describeCharacteristic(characteristic)} */`,
    ...declareUuid(characteristic, macroPrefix),
    ...declareLimits(characteristic, macroPrefix),
    ...declareType(characteristic, deviceName),
    ...declareFunctions(characteristic, deviceName),
    "",
  ];
}

function declareService(service: Service, deviceName: string) {
  const macroPrefix =
    service.name === deviceName
      ? deviceName.toUpperCase()
      : `${deviceName}_${service.name}`.toUpperCase();
  return [
    `#define ${macroPrefix}_SERVICE_UUID "${service.uuid}"`,
    ...(service.shortUuid === undefined
      ? []
      : [
          `#define ${macroPrefix}_SERVICE_UUID16 ${formatShortUuid(service.shortUuid)}`,
        ]),
  ];
}

export function generateCHeader(schema: DeviceSchema, schemaFileName: string) {
  const { deviceName, services, characteristics, firmwareUpdate } = schema;
  const guard = `${deviceName.toUpperCase()}_H`;
  const hasStruct = characteristics.some(
    (characteristic) => characteristic.kind === "struct"
  );
  const firmwareUpdateLines = firmwareUpdate
    ? [
        "/* Firmware updates: mcumgr SMP over Bluetooth, MCUboot bootloader */",
        `#define ${deviceName.toUpperCase()}_DFU_TRANSPORT_SMP 1`,
        "",
      ]
    : [];
  return [
    `/* Generated by the Fyrmira schema compiler from ${schemaFileName}. Change the schema and regenerate; don't edit this file. */`,
    "",
    `#ifndef ${guard}`,
    `#define ${guard}`,
    "",
    "#include <stdbool.h>",
    "#include <stdint.h>",
    "",
    ...services.flatMap((service) => declareService(service, deviceName)),
    "",
    ...(hasStruct ? [STRUCT_LAYOUT_NOTE, ""] : []),
    ...characteristics.flatMap((characteristic) =>
      declareCharacteristic(characteristic, deviceName)
    ),
    ...firmwareUpdateLines,
    "#endif",
    "",
  ].join("\n");
}
