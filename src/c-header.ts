import { nameRawValue, nameStructMember } from "./names.ts";
import type {
  Access,
  Characteristic,
  DeviceSchema,
  NumberCharacteristic,
  Security,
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
const STRUCT_LAYOUT_CHECKS = [
  "/* Structs go on the wire as their bytes in memory: packed and little-endian, as on nRF52 and ESP32 */",
  "#if !defined(__GNUC__) || __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__",
  '#error "The structs in this header need GCC or Clang on a little-endian target"',
  "#endif",
  "",
];
const FLOAT_LAYOUT_CHECK =
  '_Static_assert(sizeof(float) == 4 && FLT_MANT_DIG == 24, "f32 fields need IEEE 754 single-precision floats");';
const GATT_FLAGS_NOTE =
  "/* Each characteristic's GATT flags: ZEPHYR_* for Zephyr's GATT table, NIMBLE_FLAGS for NimBLE on ESP-IDF */";

const ZEPHYR_PROPERTIES: Record<Access, string> = {
  read: "BT_GATT_CHRC_READ",
  write: "BT_GATT_CHRC_WRITE",
  write_without_response: "BT_GATT_CHRC_WRITE_WITHOUT_RESP",
  notify: "BT_GATT_CHRC_NOTIFY",
  indicate: "BT_GATT_CHRC_INDICATE",
};
const ZEPHYR_READ_PERMISSIONS: Record<Security, string> = {
  none: "BT_GATT_PERM_READ",
  encrypted: "BT_GATT_PERM_READ_ENCRYPT",
  authenticated: "BT_GATT_PERM_READ_AUTHEN",
};
const ZEPHYR_WRITE_PERMISSIONS: Record<Security, string> = {
  none: "BT_GATT_PERM_WRITE",
  encrypted: "BT_GATT_PERM_WRITE_ENCRYPT",
  authenticated: "BT_GATT_PERM_WRITE_AUTHEN",
};
const NIMBLE_ACCESS_FLAGS: Record<Access, string> = {
  read: "BLE_GATT_CHR_F_READ",
  write: "BLE_GATT_CHR_F_WRITE",
  write_without_response: "BLE_GATT_CHR_F_WRITE_NO_RSP",
  notify: "BLE_GATT_CHR_F_NOTIFY",
  indicate: "BLE_GATT_CHR_F_INDICATE",
};
const NIMBLE_SECURITY_SUFFIXES: Record<Security, string | undefined> = {
  none: undefined,
  encrypted: "ENC",
  authenticated: "AUTHEN",
};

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
    characteristic.unknownRawValue !== undefined &&
      `#define ${macroPrefix}_UNKNOWN ${characteristic.unknownRawValue}`,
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

function joinFlags(flags: (string | false)[], noFlags: string) {
  const presentFlags = flags.filter((flag) => typeof flag === "string");
  if (presentFlags.length === 0) {
    return noFlags;
  }
  return presentFlags.length === 1
    ? presentFlags[0]
    : `(${presentFlags.join(" | ")})`;
}

function listNimbleFlags(characteristic: Characteristic) {
  const suffix = NIMBLE_SECURITY_SUFFIXES[characteristic.security];
  return [
    ...characteristic.access.map((access) => NIMBLE_ACCESS_FLAGS[access]),
    suffix !== undefined &&
      characteristic.access.includes("read") &&
      `BLE_GATT_CHR_F_READ_${suffix}`,
    suffix !== undefined &&
      isWritable(characteristic) &&
      `BLE_GATT_CHR_F_WRITE_${suffix}`,
    suffix !== undefined &&
      isPushed(characteristic) &&
      `BLE_GATT_CHR_F_NOTIFY_INDICATE_${suffix}`,
  ];
}

function declareGattFlags(characteristic: Characteristic, macroPrefix: string) {
  const { access, security } = characteristic;
  const zephyrPermissions = joinFlags(
    [
      access.includes("read") && ZEPHYR_READ_PERMISSIONS[security],
      isWritable(characteristic) && ZEPHYR_WRITE_PERMISSIONS[security],
    ],
    "BT_GATT_PERM_NONE"
  );
  return [
    `#define ${macroPrefix}_ZEPHYR_PROPERTIES ${joinFlags(
      access.map((item) => ZEPHYR_PROPERTIES[item]),
      "0"
    )}`,
    `#define ${macroPrefix}_ZEPHYR_PERMISSIONS ${zephyrPermissions}`,
    ...(isPushed(characteristic)
      ? [
          `#define ${macroPrefix}_ZEPHYR_CCC_PERMISSIONS (BT_GATT_PERM_READ | ${ZEPHYR_WRITE_PERMISSIONS[security]})`,
        ]
      : []),
    `#define ${macroPrefix}_NIMBLE_FLAGS ${joinFlags(listNimbleFlags(characteristic), "0")}`,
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
    ...declareGattFlags(characteristic, macroPrefix),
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
  const structs = characteristics.filter(
    (characteristic) => characteristic.kind === "struct"
  );
  const hasFloatField = structs.some((characteristic) =>
    characteristic.fields.some(
      (field) => field.kind === "number" && field.type === "f32"
    )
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
    ...(hasFloatField ? ["#include <float.h>"] : []),
    "#include <stdbool.h>",
    "#include <stdint.h>",
    "",
    ...services.flatMap((service) => declareService(service, deviceName)),
    "",
    ...(structs.length > 0 ? STRUCT_LAYOUT_CHECKS : []),
    ...(hasFloatField ? [FLOAT_LAYOUT_CHECK, ""] : []),
    GATT_FLAGS_NOTE,
    "",
    ...characteristics.flatMap((characteristic) =>
      declareCharacteristic(characteristic, deviceName)
    ),
    ...firmwareUpdateLines,
    "#endif",
    "",
  ].join("\n");
}
