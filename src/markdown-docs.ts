import { formatHexByte } from "./c-values.ts";
import { describeMeasurement } from "./descriptors.ts";
import { toPascalCase } from "./names.ts";
import type {
  Characteristic,
  DeviceSchema,
  FlagsCharacteristic,
  LimitedNumber,
  Service,
  StructCharacteristic,
} from "./value-types.ts";
import {
  CHALLENGE_BYTE_LENGTH,
  convertToUnit,
  describeScaledNumber,
  describeType,
  findFieldByteLength,
  findRangeInUnit,
  findStructByteLength,
  formatRawHex,
  formatShortUuid,
  isConfirmedCommand,
  isPlainCommand,
  NUMBER_TYPES,
  SERIES_SEQUENCE_TYPE,
  SMP_CHARACTERISTIC_UUID,
  SMP_SERVICE_UUID,
} from "./value-types.ts";

const EXAMPLE_RAW_VALUE = 1234;
const NUMBER_KINDS: Characteristic["kind"][] = [
  "number",
  "struct",
  "flags",
  "array",
  "series",
];

const SECURITY_NOTES = {
  encrypted:
    "- **encrypted**: the phone must pair with the device before it can use the characteristic.",
  authenticated:
    "- **authenticated**: pairing must also be protected against a man in the middle. Which pairing method the phone and the device use depends on the device's display and buttons.",
};

function formatNumberRange(value: LimitedNumber) {
  const { minimum, maximum } = findRangeInUnit(value);
  const range = [`${minimum} to ${maximum}`, value.unit]
    .filter(Boolean)
    .join(" ");
  return value.unknownRawValue === undefined
    ? range
    : `${range}; ${formatRawHex(value.unknownRawValue, value.type)} means not known`;
}

function formatRange(characteristic: Characteristic) {
  const hasRange =
    characteristic.kind === "number" ||
    characteristic.kind === "array" ||
    characteristic.kind === "series";
  return hasRange ? formatNumberRange(characteristic) : "";
}

function formatTableText(text: string) {
  return text.replaceAll("|", "\\|");
}

function formatStandard(characteristic: Characteristic) {
  const { standard, measurement } = characteristic;
  if (!standard) {
    return "";
  }
  return measurement
    ? ` (${standard.title}, measures ${describeMeasurement(measurement)})`
    : ` (${standard.title})`;
}

function formatRow(characteristic: Characteristic, hasSecurityColumn: boolean) {
  const { key, standard, access, security, uuid, description } = characteristic;
  const cells = [
    `\`${key}\`${formatStandard(characteristic)}${description ? `: ${formatTableText(description)}` : ""}`,
    describeType(characteristic),
    access.join(", "),
    formatRange(characteristic),
    ...(hasSecurityColumn ? [security] : []),
    `\`${standard ? formatShortUuid(standard.shortUuid) : uuid}\``,
  ];
  return `| ${cells.join(" | ")} |`;
}

function describeService(
  service: Service,
  characteristics: Characteristic[],
  hasSecurityColumn: boolean
) {
  const serviceCharacteristics = characteristics.filter(
    (characteristic) => characteristic.serviceName === service.name
  );
  const shortUuid =
    service.shortUuid === undefined
      ? ""
      : ` (${formatShortUuid(service.shortUuid)})`;
  return [
    `## ${service.title} service${shortUuid}`,
    "",
    `UUID \`${service.uuid}\``,
    "",
    `| Characteristic | Type | Access | Range |${hasSecurityColumn ? " Security |" : ""} UUID |`,
    `| --- | --- | --- | --- |${hasSecurityColumn ? " --- |" : ""} --- |`,
    ...serviceCharacteristics.map((characteristic) =>
      formatRow(characteristic, hasSecurityColumn)
    ),
    "",
  ];
}

function describeStruct(characteristic: StructCharacteristic) {
  let offset = 0;
  const rows = characteristic.fields.map((field) => {
    const cells =
      field.kind === "bool"
        ? ["bool", ""]
        : [describeScaledNumber(field), formatNumberRange(field)];
    const row = `| \`${field.name}\` | ${offset} | ${cells.join(" | ")} |`;
    offset += findFieldByteLength(field);
    return row;
  });
  return [
    `### \`${characteristic.key}\`, ${findStructByteLength(characteristic.fields)} bytes`,
    "",
    "| Field | Offset | Type | Range |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
  ];
}

function describeFlags(characteristic: FlagsCharacteristic) {
  return `- \`${characteristic.key}\`: ${characteristic.bits.map((bit, index) => `bit ${index} ${bit}`).join(", ")}`;
}

function describeWireFormat(characteristics: Characteristic[]) {
  const hasKind = (kind: Characteristic["kind"]) =>
    characteristics.some((characteristic) => characteristic.kind === kind);
  const scaledExample = characteristics.find(
    (characteristic) =>
      characteristic.kind === "number" &&
      characteristic.scale !== 1 &&
      NUMBER_TYPES[characteristic.type].isInteger
  );
  const scaledLine =
    scaledExample?.kind === "number" &&
    `- A scaled value travels as a whole number: \`${scaledExample.key}\` sends ${EXAMPLE_RAW_VALUE} for ${[convertToUnit(EXAMPLE_RAW_VALUE, scaledExample.scale), scaledExample.unit].filter(Boolean).join(" ")}.`;
  return [
    NUMBER_KINDS.some(hasKind) && "- Numbers are little-endian.",
    scaledLine,
    hasKind("bool") && "- A bool is one byte, 0 or 1.",
    hasKind("text") && "- Strings and secrets are UTF-8, with no terminator.",
    hasKind("enum") &&
      "- An enum is one byte: the position of its value in the list, from 0.",
    hasKind("struct") &&
      "- A struct’s fields follow each other in order, with no padding.",
    hasKind("flags") &&
      "- Flags are one unsigned number, 1, 2 or 4 bytes wide for up to 8, 16 or 32 names; bit 0 is the first name. Bits without a name stay 0.",
    hasKind("array") &&
      "- An array’s values follow each other with no count in front; the length of the write or read says how many there are.",
    hasKind("series") &&
      `- A series notification starts with a ${SERIES_SEQUENCE_TYPE} sequence, the number of samples the device sent before this notification’s first one, then the samples in order, one interval apart.`,
    characteristics.some(isPlainCommand) &&
      "- A command is a write of one byte, 0x01; the device refuses any other write.",
    characteristics.some(isConfirmedCommand) &&
      `- A confirmed command takes two steps: read it for a fresh random challenge of ${CHALLENGE_BYTE_LENGTH} bytes, then write those bytes back. Each read gives a new challenge and each write uses it up, so ask the user before the read.`,
    ...characteristics.flatMap((characteristic) =>
      characteristic.kind === "number" &&
      characteristic.wideFormatFlag !== undefined
        ? [
            `- \`${characteristic.key}\` sends flags ${formatHexByte(characteristic.prefix?.[0] ?? 0)} then one byte while its value fits in one, and flags ${formatHexByte(characteristic.wideFormatFlag)} then a ${characteristic.type} above that.`,
          ]
        : []
    ),
  ].filter((line) => typeof line === "string");
}

export function generateMarkdownDocs(
  schema: DeviceSchema,
  schemaFileName: string
) {
  const { deviceName, services, characteristics, firmwareUpdate } = schema;
  const securityLevels = [
    ...new Set(
      characteristics.map((characteristic) => characteristic.security)
    ),
  ].filter((security) => security !== "none");
  const structs = characteristics.filter(
    (characteristic) => characteristic.kind === "struct"
  );
  const enums = characteristics.filter(
    (characteristic) => characteristic.kind === "enum"
  );
  const flagsList = characteristics.filter(
    (characteristic) => characteristic.kind === "flags"
  );
  const wireFormat = describeWireFormat(characteristics);
  return [
    `# ${toPascalCase(deviceName)} Bluetooth interface`,
    "",
    `Generated by the Fyrmira schema compiler from \`${schemaFileName}\`. Change the schema and regenerate; don’t edit this file.`,
    "",
    ...services.flatMap((service) =>
      describeService(service, characteristics, securityLevels.length > 0)
    ),
    ...(structs.length > 0
      ? ["## Structs", "", ...structs.flatMap(describeStruct)]
      : []),
    ...(flagsList.length > 0
      ? ["## Flags", "", ...flagsList.map(describeFlags), ""]
      : []),
    ...(enums.length > 0
      ? [
          "## Enums",
          "",
          ...enums.map(
            (characteristic) =>
              `- \`${characteristic.key}\`: ${characteristic.values.map((value, index) => `${index + (characteristic.firstCode ?? 0)} ${value}`).join(", ")}`
          ),
          "",
        ]
      : []),
    ...(wireFormat.length > 0 ? ["## On the wire", "", ...wireFormat, ""] : []),
    ...(securityLevels.length > 0
      ? [
          "## Security",
          "",
          ...securityLevels.map((security) => SECURITY_NOTES[security]),
          "",
        ]
      : []),
    ...(firmwareUpdate
      ? [
          "## Firmware updates",
          "",
          `Updates use mcumgr’s SMP protocol over Bluetooth, with the MCUboot bootloader: SMP service \`${SMP_SERVICE_UUID}\`, characteristic \`${SMP_CHARACTERISTIC_UUID}\`.`,
          "",
        ]
      : []),
  ].join("\n");
}
