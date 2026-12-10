import { nameRawValue } from "./names.ts";
import type {
  Characteristic,
  ItemListCharacteristic,
  LimitedNumber,
  NumberTypeName,
} from "./value-types.ts";
import {
  convertToRaw,
  findFlagsType,
  hasFixedByteLength,
  NUMBER_TYPES,
} from "./value-types.ts";

export type ValueCharacteristic = Exclude<Characteristic, { kind: "command" }>;

// How one value crosses the C interface: its parameters, and how the glue decodes into it
export interface CValue {
  arguments: string[];
  callbackArguments: string[];
  decodeArguments: string[];
  decodeParameters: string[];
  locals: string[];
  parameters: string[];
}

// Names the codecs and the glue already use beside the value
const TAKEN_NAMES = new Set([
  "bytes",
  "count",
  "index",
  "length",
  "received",
  "received_count",
  "sequence",
]);
const FRACTION_OR_EXPONENT_PATTERN = /[.e]/u;

export function formatMacroPrefix(key: string, deviceName: string) {
  return `${deviceName}_${key}`.toUpperCase();
}

export function formatHexByte(byte: number) {
  return `0x${byte.toString(16).padStart(2, "0")}`;
}

export function formatCommandMacro(deviceName: string) {
  return `${deviceName.toUpperCase()}_RUN_COMMAND`;
}

export function formatChallengeMacro(deviceName: string) {
  return `${deviceName.toUpperCase()}_CHALLENGE_BYTES`;
}

export function formatTypeName(key: string, deviceName: string) {
  return `${deviceName}_${key}`;
}

export function nameCValue(characteristic: Characteristic) {
  const valueName = nameRawValue(characteristic);
  return TAKEN_NAMES.has(valueName) ? `${valueName}_value` : valueName;
}

export function findCType(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  const typeName = formatTypeName(characteristic.key, deviceName);
  switch (characteristic.kind) {
    case "bool":
      return "bool";
    case "enum":
      return `enum ${typeName}`;
    case "struct":
      return `struct ${typeName}`;
    case "flags":
      return NUMBER_TYPES[findFlagsType(characteristic.bits.length)].cType;
    case "text":
      return "char";
    default:
      return NUMBER_TYPES[characteristic.type].cType;
  }
}

function describeItemList(
  characteristic: ItemListCharacteristic,
  valueName: string,
  macroPrefix: string
): CValue {
  const { cType } = NUMBER_TYPES[characteristic.type];
  if (characteristic.kind === "array" && hasFixedByteLength(characteristic)) {
    const length = `${macroPrefix}_LENGTH`;
    return {
      arguments: [valueName],
      parameters: [`const ${cType} ${valueName}[${length}]`],
      locals: [`${cType} ${valueName}[${length}];`],
      decodeParameters: [`${cType} ${valueName}[${length}]`],
      decodeArguments: [valueName],
      callbackArguments: [valueName],
    };
  }
  const isSeries = characteristic.kind === "series";
  return {
    arguments: [...(isSeries ? ["sequence"] : []), valueName, "count"],
    parameters: [
      ...(isSeries ? ["uint32_t sequence"] : []),
      `const ${cType} *${valueName}`,
      "size_t count",
    ],
    locals: [
      `${cType} ${valueName}[${macroPrefix}_MAX_LENGTH];`,
      "size_t count;",
    ],
    decodeParameters: [
      `${cType} ${valueName}[${macroPrefix}_MAX_LENGTH]`,
      "size_t *count",
    ],
    decodeArguments: [valueName, "&count"],
    callbackArguments: [valueName, "count"],
  };
}

export function describeCValue(
  characteristic: ValueCharacteristic,
  deviceName: string
): CValue {
  const valueName = nameCValue(characteristic);
  const macroPrefix = formatMacroPrefix(characteristic.key, deviceName);
  if (characteristic.kind === "array" || characteristic.kind === "series") {
    return describeItemList(characteristic, valueName, macroPrefix);
  }
  const cType = findCType(characteristic, deviceName);
  if (characteristic.kind === "text") {
    const text = `char ${valueName}[${macroPrefix}_MAX_LENGTH + 1]`;
    return {
      arguments: [valueName],
      parameters: [`const char *${valueName}`],
      locals: [`${text};`],
      decodeParameters: [text],
      decodeArguments: [valueName],
      callbackArguments: [valueName],
    };
  }
  if (characteristic.kind === "struct") {
    return {
      arguments: [valueName],
      parameters: [`const ${cType} *${valueName}`],
      locals: [`${cType} ${valueName};`],
      decodeParameters: [`${cType} *${valueName}`],
      decodeArguments: [`&${valueName}`],
      callbackArguments: [`&${valueName}`],
    };
  }
  return {
    arguments: [valueName],
    parameters: [`${cType} ${valueName}`],
    locals: [`${cType} ${valueName};`],
    decodeParameters: [`${cType} *${valueName}`],
    decodeArguments: [`&${valueName}`],
    callbackArguments: [valueName],
  };
}

function formatBytesAt(offset: string) {
  return offset === "0" ? "bytes" : `&bytes[${offset}]`;
}

const UNSIGNED_TYPES: Record<NumberTypeName, string> = {
  u8: "uint8_t",
  i8: "uint8_t",
  u16: "uint16_t",
  i16: "uint16_t",
  u32: "uint32_t",
  i32: "uint32_t",
  f32: "uint32_t",
};

// One statement that writes a number little-endian at an offset of bytes
export function formatPut(
  type: NumberTypeName,
  offset: string,
  value: string,
  devicePrefix: string
) {
  const { byteLength } = NUMBER_TYPES[type];
  if (type === "f32") {
    return `${devicePrefix}_put_f32(${formatBytesAt(offset)}, ${value});`;
  }
  const isSigned = NUMBER_TYPES[type].minimum < 0;
  const unsignedValue = isSigned ? `(${UNSIGNED_TYPES[type]})${value}` : value;
  if (byteLength === 1) {
    return `bytes[${offset}] = ${unsignedValue};`;
  }
  return `${devicePrefix}_put_le${byteLength * 8}(${formatBytesAt(offset)}, ${unsignedValue});`;
}

// The number at an offset of bytes, read little-endian
export function formatGet(
  type: NumberTypeName,
  offset: string,
  devicePrefix: string
) {
  const { byteLength, cType } = NUMBER_TYPES[type];
  if (type === "f32") {
    return `${devicePrefix}_get_f32(${formatBytesAt(offset)})`;
  }
  const unsignedValue =
    byteLength === 1
      ? `bytes[${offset}]`
      : `${devicePrefix}_get_le${byteLength * 8}(${formatBytesAt(offset)})`;
  return NUMBER_TYPES[type].minimum < 0
    ? `(${cType})${unsignedValue}`
    : unsignedValue;
}

export function formatCNumber(value: LimitedNumber, valueInUnit: number) {
  const rawValue = convertToRaw(valueInUnit, value);
  if (NUMBER_TYPES[value.type].isInteger) {
    return String(rawValue);
  }
  const literal = String(rawValue);
  return FRACTION_OR_EXPONENT_PATTERN.test(literal)
    ? `${literal}f`
    : `${literal}.0f`;
}

// The raw limits worth checking: one at or past the type's own bound always holds, and the SIG's not-known value passes
export function listRawLimitChecks(
  value: LimitedNumber,
  valueExpression: string,
  macroPrefix: string
) {
  const checks = listRangeChecks(value, valueExpression, macroPrefix);
  return value.unknownRawValue === undefined || checks.length === 0
    ? checks
    : [
        `(${checks.join(" || ")}) && ${valueExpression} != ${macroPrefix}_UNKNOWN`,
      ];
}

function listRangeChecks(
  value: LimitedNumber,
  valueExpression: string,
  macroPrefix: string
) {
  if (value.type === "f32") {
    const minimum =
      value.minimum === undefined ? "-FLT_MAX" : `${macroPrefix}_MIN`;
    const maximum =
      value.maximum === undefined ? "FLT_MAX" : `${macroPrefix}_MAX`;
    return [
      `!(${valueExpression} >= ${minimum} && ${valueExpression} <= ${maximum})`,
    ];
  }
  const numberType = NUMBER_TYPES[value.type];
  return [
    value.minimum !== undefined &&
      convertToRaw(value.minimum, value) > numberType.minimum &&
      `${valueExpression} < ${macroPrefix}_MIN`,
    value.maximum !== undefined &&
      convertToRaw(value.maximum, value) < numberType.maximum &&
      `${valueExpression} > ${macroPrefix}_MAX`,
  ].filter((check) => typeof check === "string");
}

// A raw value's bytes on the wire, for initialising a stored value
export function encodeRawBytes(rawValue: number, type: NumberTypeName) {
  const BITS_PER_BYTE = 8;
  const BYTE_RANGE = 256;
  const { byteLength } = NUMBER_TYPES[type];
  const unsignedValue =
    rawValue < 0 ? rawValue + 2 ** (BITS_PER_BYTE * byteLength) : rawValue;
  return Array.from(
    { length: byteLength },
    (_, index) => Math.floor(unsignedValue / BYTE_RANGE ** index) % BYTE_RANGE
  );
}
