import {
  declareByteHelpers,
  declareCodecs,
  listCodedNumberTypes,
  usesText,
} from "./c-codecs.ts";
import {
  describeCValue,
  formatChallengeMacro,
  formatCNumber,
  formatCommandMacro,
  formatMacroPrefix,
  formatTypeName,
} from "./c-values.ts";
import { describeMeasurement } from "./descriptors.ts";
import { nameStructMember } from "./names.ts";
import type {
  Access,
  Characteristic,
  DeviceSchema,
  LimitedNumber,
  Security,
  Service,
  StructField,
} from "./value-types.ts";
import {
  CHALLENGE_BYTE_LENGTH,
  describeType,
  findFlagsType,
  findMaxByteLength,
  formatShortUuid,
  hasFixedByteLength,
  isConfirmedCommand,
  isPlainCommand,
  isPushed,
  isWritable,
  NUMBER_TYPES,
} from "./value-types.ts";

const FLOAT_LAYOUT_CHECK =
  '_Static_assert(sizeof(float) == 4 && FLT_MANT_DIG == 24, "f32 values need IEEE 754 single-precision floats");';
const GATT_FLAGS_NOTE =
  "/* Each characteristic's GATT flags: ZEPHYR_* for Zephyr's GATT table, NIMBLE_FLAGS for NimBLE on ESP-IDF */";
const CODEC_NOTE =
  "/* _encode returns the byte length and _decode 0; both return -EMSGSIZE for a wrong length and -EINVAL for a value outside its limits */";
const SERIES_NOTE =
  "/* A series' sequence is how many samples the device sent before this notification's first one, so the app can place samples in time and spot lost ones */";
const GLUE_NOTE = [
  "/* The generated _zephyr.c or _nimble.c implements _set, _notify and _indicate, which return 0 or a negative errno;",
  " * your firmware implements each _on_ callback. Zephyr's _notify and _indicate return -ENOTCONN when no app is subscribed.",
  " * A read fails with Unlikely Error until the firmware sets the value, unless the SIG defines a not-known value to start from.",
  " * An Environmental Sensing _notify returns 0 without notifying when the value is the one it last sent.",
  " * A secret's buffer is cleared once its _on_ callback returns, so copy the text, not the pointer. */",
];
const RUN_COMMAND_NOTE =
  "/* A command runs on a write of exactly this byte; any other write is refused */";
const RUN_COMMAND_BYTE = "0x01";
const CHALLENGE_NOTE =
  "/* A confirmed command hands out a fresh random challenge of this many bytes on each read, and runs on a write of it; each write uses it up */";
const BITS_PER_HEX_DIGIT = 4;
const BITS_PER_BYTE = 8;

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

function formatFlagBit(bitIndex: number, byteLength: number) {
  const hexDigits = (byteLength * BITS_PER_BYTE) / BITS_PER_HEX_DIGIT;
  return `0x${(2 ** bitIndex).toString(16).toUpperCase().padStart(hexDigits, "0")}U`;
}

function declareType(characteristic: Characteristic, deviceName: string) {
  const typeName = formatTypeName(characteristic.key, deviceName);
  if (characteristic.kind === "enum") {
    return [
      `enum ${typeName} {`,
      ...characteristic.values.map(
        (value, index) =>
          `\t${formatMacroPrefix(`${characteristic.key}_${value}`, deviceName)} = ${index + (characteristic.firstCode ?? 0)},`
      ),
      "};",
    ];
  }
  if (characteristic.kind === "flags") {
    const { byteLength } =
      NUMBER_TYPES[findFlagsType(characteristic.bits.length)];
    const allBits = 2 ** characteristic.bits.length - 1;
    const hexDigits = (byteLength * BITS_PER_BYTE) / BITS_PER_HEX_DIGIT;
    return [
      ...characteristic.bits.map(
        (bit, index) =>
          `#define ${formatMacroPrefix(`${characteristic.key}_${bit}`, deviceName)} ${formatFlagBit(index, byteLength)}`
      ),
      `#define ${formatMacroPrefix(characteristic.key, deviceName)}_ALL 0x${allBits.toString(16).toUpperCase().padStart(hexDigits, "0")}U`,
    ];
  }
  if (characteristic.kind !== "struct") {
    return [];
  }
  return [
    `struct ${typeName} {`,
    ...characteristic.fields.map(declareStructMember),
    "};",
  ];
}

function declareRange(value: LimitedNumber, macroPrefix: string) {
  return [
    value.minimum !== undefined &&
      `#define ${macroPrefix}_MIN ${formatCNumber(value, value.minimum)}`,
    value.maximum !== undefined &&
      `#define ${macroPrefix}_MAX ${formatCNumber(value, value.maximum)}`,
    value.unknownRawValue !== undefined &&
      `#define ${macroPrefix}_UNKNOWN ${value.unknownRawValue}`,
  ].filter((line) => typeof line === "string");
}

function declareLengths(characteristic: Characteristic, macroPrefix: string) {
  if (characteristic.kind === "text" || characteristic.kind === "series") {
    return [`#define ${macroPrefix}_MAX_LENGTH ${characteristic.maxLength}`];
  }
  if (characteristic.kind !== "array") {
    return [];
  }
  if (hasFixedByteLength(characteristic)) {
    return [`#define ${macroPrefix}_LENGTH ${characteristic.maxLength}`];
  }
  return [
    ...(characteristic.minLength > 0
      ? [`#define ${macroPrefix}_MIN_LENGTH ${characteristic.minLength}`]
      : []),
    `#define ${macroPrefix}_MAX_LENGTH ${characteristic.maxLength}`,
  ];
}

function declareLimits(characteristic: Characteristic, macroPrefix: string) {
  const lengths = [
    ...declareLengths(characteristic, macroPrefix),
    ...(characteristic.kind === "command"
      ? []
      : [
          `#define ${macroPrefix}_MAX_BYTES ${findMaxByteLength(characteristic)}`,
        ]),
    ...(characteristic.kind === "series"
      ? [`#define ${macroPrefix}_INTERVAL_MS ${characteristic.interval}`]
      : []),
  ];
  if (characteristic.kind === "number" || characteristic.kind === "array") {
    return [...declareRange(characteristic, macroPrefix), ...lengths];
  }
  if (characteristic.kind !== "struct") {
    return lengths;
  }
  return [
    ...characteristic.fields.flatMap((field) =>
      field.kind === "number"
        ? declareRange(field, `${macroPrefix}_${field.name.toUpperCase()}`)
        : []
    ),
    ...lengths,
  ];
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

// A confirmed command hands out its challenge on a read
function listGattAccess(characteristic: Characteristic): Access[] {
  return isConfirmedCommand(characteristic)
    ? ["read", ...characteristic.access]
    : characteristic.access;
}

function listNimbleFlags(characteristic: Characteristic) {
  const suffix = NIMBLE_SECURITY_SUFFIXES[characteristic.security];
  const access = listGattAccess(characteristic);
  return [
    ...access.map((item) => NIMBLE_ACCESS_FLAGS[item]),
    suffix !== undefined &&
      access.includes("read") &&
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
  const { security } = characteristic;
  const access = listGattAccess(characteristic);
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
  const parameters = describeCValue(characteristic, deviceName).parameters.join(
    ", "
  );
  return [
    access.includes("notify") &&
      `int ${deviceName}_${key}_notify(${parameters});`,
    access.includes("indicate") &&
      `int ${deviceName}_${key}_indicate(${parameters});`,
    access.includes("read") &&
      !isPushed(characteristic) &&
      `int ${deviceName}_${key}_set(${parameters});`,
    isWritable(characteristic) &&
      `void ${deviceName}_on_${key}_write(${parameters});`,
  ].filter((line) => typeof line === "string");
}

function describeCharacteristic(characteristic: Characteristic) {
  const { key, standard, access, security, description, measurement } =
    characteristic;
  return [
    key,
    description && formatCommentText(description),
    standard && `${standard.title} (${formatShortUuid(standard.shortUuid)})`,
    measurement && `measures ${describeMeasurement(measurement)}`,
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
  const macroPrefix = formatMacroPrefix(characteristic.key, deviceName);
  return [
    `/* ${describeCharacteristic(characteristic)} */`,
    ...declareUuid(characteristic, macroPrefix),
    ...declareGattFlags(characteristic, macroPrefix),
    ...declareLimits(characteristic, macroPrefix),
    ...declareType(characteristic, deviceName),
    ...declareCodecs(characteristic, deviceName),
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

// A description in a comment never ends the comment early
function formatCommentText(text: string) {
  return text.replaceAll("*/", "* /");
}

function usesFloat(characteristics: Characteristic[]) {
  return listCodedNumberTypes(characteristics).has("f32");
}

export function generateCHeader(schema: DeviceSchema, schemaFileName: string) {
  const { deviceName, services, characteristics, firmwareUpdate } = schema;
  const guard = `${deviceName.toUpperCase()}_H`;
  const hasFloat = usesFloat(characteristics);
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
    "#include <errno.h>",
    ...(hasFloat ? ["#include <float.h>"] : []),
    "#include <stdbool.h>",
    "#include <stddef.h>",
    "#include <stdint.h>",
    ...(hasFloat || usesText(characteristics) ? ["#include <string.h>"] : []),
    "",
    ...services.flatMap((service) => declareService(service, deviceName)),
    "",
    ...(characteristics.some(isPlainCommand)
      ? [
          RUN_COMMAND_NOTE,
          `#define ${formatCommandMacro(deviceName)} ${RUN_COMMAND_BYTE}`,
          "",
        ]
      : []),
    ...(characteristics.some(isConfirmedCommand)
      ? [
          CHALLENGE_NOTE,
          `#define ${formatChallengeMacro(deviceName)} ${CHALLENGE_BYTE_LENGTH}`,
          "",
        ]
      : []),
    ...(hasFloat ? [FLOAT_LAYOUT_CHECK, ""] : []),
    ...declareByteHelpers(listCodedNumberTypes(characteristics), deviceName),
    GATT_FLAGS_NOTE,
    CODEC_NOTE,
    ...(characteristics.some(({ kind }) => kind === "series")
      ? [SERIES_NOTE]
      : []),
    ...GLUE_NOTE,
    "",
    ...characteristics.flatMap((characteristic) =>
      declareCharacteristic(characteristic, deviceName)
    ),
    "/* NimBLE on ESP-IDF: call after nimble_port_init() and before the host starts */",
    `int ${deviceName}_nimble_register(void);`,
    "",
    ...firmwareUpdateLines,
    "#endif",
    "",
  ].join("\n");
}
