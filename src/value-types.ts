export type Access =
  | "read"
  | "write"
  | "write_without_response"
  | "notify"
  | "indicate";

export type Security = "none" | "encrypted" | "authenticated";

export type NumberTypeName =
  | "u8"
  | "u16"
  | "u32"
  | "i8"
  | "i16"
  | "i32"
  | "f32";

interface NumberType {
  byteLength: number;
  cType: string;
  dataViewType: string;
  isInteger: boolean;
  maximum: number;
  minimum: number;
}

const FLOAT32_MAXIMUM = 3.402_823_466_385_288_6e38;

export const NUMBER_TYPES: Record<NumberTypeName, NumberType> = {
  u8: {
    cType: "uint8_t",
    byteLength: 1,
    dataViewType: "Uint8",
    minimum: 0,
    maximum: 255,
    isInteger: true,
  },
  u16: {
    cType: "uint16_t",
    byteLength: 2,
    dataViewType: "Uint16",
    minimum: 0,
    maximum: 65_535,
    isInteger: true,
  },
  u32: {
    cType: "uint32_t",
    byteLength: 4,
    dataViewType: "Uint32",
    minimum: 0,
    maximum: 4_294_967_295,
    isInteger: true,
  },
  i8: {
    cType: "int8_t",
    byteLength: 1,
    dataViewType: "Int8",
    minimum: -128,
    maximum: 127,
    isInteger: true,
  },
  i16: {
    cType: "int16_t",
    byteLength: 2,
    dataViewType: "Int16",
    minimum: -32_768,
    maximum: 32_767,
    isInteger: true,
  },
  i32: {
    cType: "int32_t",
    byteLength: 4,
    dataViewType: "Int32",
    minimum: -2_147_483_648,
    maximum: 2_147_483_647,
    isInteger: true,
  },
  f32: {
    cType: "float",
    byteLength: 4,
    dataViewType: "Float32",
    minimum: -FLOAT32_MAXIMUM,
    maximum: FLOAT32_MAXIMUM,
    isInteger: false,
  },
};

export interface StandardDescription {
  shortUuid: number;
  title: string;
}

// What an Environmental Sensing value measures, so apps tell instances of one characteristic apart
export interface Measurement {
  application: string;
  period: number;
  sampling: string;
  uncertainty?: number;
  updateInterval: number;
}

interface BaseCharacteristic {
  access: Access[];
  description?: string;
  key: string;
  line: number;
  measurement?: Measurement;
  security: Security;
  serviceName: string;
  standard?: StandardDescription;
  uuid: string;
}

export interface ScaledNumber {
  scale: number;
  type: NumberTypeName;
  unit?: string;
}

// A number with the limits the app may write, in the unit
export type LimitedNumber = ScaledNumber & {
  maximum?: number;
  minimum?: number;
  unknownRawValue?: number;
};

// A SIG value can follow constant flag bytes, travel as an IEEE 11073 medfloat32 with the scale's exponent,
// or travel as one byte when it fits, with wideFormatFlag set in the flags when it needs its full type
export interface NumberFraming {
  isMedicalFloat?: boolean;
  prefix?: number[];
  wideFormatFlag?: number;
}

export type NumberCharacteristic = BaseCharacteristic &
  LimitedNumber &
  NumberFraming & { kind: "number" };

export type BoolCharacteristic = BaseCharacteristic & { kind: "bool" };

export type TextCharacteristic = BaseCharacteristic & {
  kind: "text";
  isSecret: boolean;
  maxLength: number;
};

export type CommandCharacteristic = BaseCharacteristic & {
  kind: "command";
  isConfirmed: boolean;
};

export const CHALLENGE_BYTE_LENGTH = 8;

export function isConfirmedCommand(characteristic: Characteristic) {
  return characteristic.kind === "command" && characteristic.isConfirmed;
}

export function isPlainCommand(characteristic: Characteristic) {
  return characteristic.kind === "command" && !characteristic.isConfirmed;
}

// A SIG enum can start at a code above 0
export type EnumCharacteristic = BaseCharacteristic & {
  firstCode?: number;
  kind: "enum";
  values: string[];
};

export type StructField = { name: string } & (
  | ({ kind: "number" } & LimitedNumber)
  | { kind: "bool" }
);

export type StructCharacteristic = BaseCharacteristic & {
  kind: "struct";
  fields: StructField[];
};

export type FlagsCharacteristic = BaseCharacteristic & {
  kind: "flags";
  bits: string[];
};

// A fixed-length array has the same minimum and maximum length
export type ArrayCharacteristic = BaseCharacteristic &
  LimitedNumber & { kind: "array"; minLength: number; maxLength: number };

// Samples taken every interval milliseconds, sent after the index of the first
export type SeriesCharacteristic = BaseCharacteristic &
  LimitedNumber & { kind: "series"; interval: number; maxLength: number };

export type Characteristic =
  | NumberCharacteristic
  | BoolCharacteristic
  | TextCharacteristic
  | CommandCharacteristic
  | EnumCharacteristic
  | StructCharacteristic
  | FlagsCharacteristic
  | ArrayCharacteristic
  | SeriesCharacteristic;

export type ItemListCharacteristic = ArrayCharacteristic | SeriesCharacteristic;

export interface Service {
  name: string;
  shortUuid?: number;
  title: string;
  uuid: string;
}

export interface FirmwareUpdate {
  bootloader: "mcuboot";
  transport: "mcumgr";
}

export interface DeviceSchema {
  characteristics: Characteristic[];
  deviceName: string;
  firmwareUpdate?: FirmwareUpdate;
  services: Service[];
}

export const SMP_SERVICE_UUID = "8d53dc1d-1db7-4cd3-868b-8a527460aa84";
export const SMP_CHARACTERISTIC_UUID = "da2e7828-fbce-4e01-ae9e-261174997c48";

export const MAX_ATTRIBUTE_LENGTH = 512;

// ATT's default MTU of 23 bytes leaves 20 for a notification until the app negotiates more
export const DEFAULT_NOTIFICATION_LENGTH = 20;

const BOOL_BYTE_LENGTH = 1;
const ENUM_BYTE_LENGTH = 1;
const BITS_PER_BYTE = 8;
export const SERIES_SEQUENCE_TYPE: NumberTypeName = "u32";
export const MAX_FLAGS = 32;
export const MEDICAL_FLOAT_NAME = "medfloat32";
const FLAGS_TYPES: NumberTypeName[] = ["u8", "u16", "u32"];

export function isWritable(characteristic: Characteristic) {
  return (
    characteristic.access.includes("write") ||
    characteristic.access.includes("write_without_response")
  );
}

export function isPushed(characteristic: Characteristic) {
  return (
    characteristic.access.includes("notify") ||
    characteristic.access.includes("indicate")
  );
}

// Whole-number divisors print exactly (21.34), where multiplying by 0.01 can print 21.340000000000003
export function findScaleDivisor(scale: number) {
  const divisor = Math.round(1 / scale);
  return divisor > 1 && Math.abs(divisor * scale - 1) < 1e-9
    ? divisor
    : undefined;
}

export function convertToUnit(rawValue: number, scale: number) {
  const divisor = findScaleDivisor(scale);
  return divisor ? rawValue / divisor : rawValue * scale;
}

export function convertToRaw(valueInUnit: number, value: ScaledNumber) {
  const divisor = findScaleDivisor(value.scale);
  const rawValue = divisor ? valueInUnit * divisor : valueInUnit / value.scale;
  return NUMBER_TYPES[value.type].isInteger ? Math.round(rawValue) : rawValue;
}

export function findTypeRangeInUnit(value: ScaledNumber) {
  const numberType = NUMBER_TYPES[value.type];
  return {
    minimum: convertToUnit(numberType.minimum, value.scale),
    maximum: convertToUnit(numberType.maximum, value.scale),
  };
}

export function findRangeInUnit(value: LimitedNumber) {
  const typeRange = findTypeRangeInUnit(value);
  return {
    minimum: value.minimum ?? typeRange.minimum,
    maximum: value.maximum ?? typeRange.maximum,
  };
}

export function findFieldByteLength(field: StructField) {
  return field.kind === "bool"
    ? BOOL_BYTE_LENGTH
    : NUMBER_TYPES[field.type].byteLength;
}

export function findStructByteLength(fields: StructField[]) {
  return fields.reduce((total, field) => total + findFieldByteLength(field), 0);
}

// The smallest whole-byte number that holds every flag
export function findFlagsType(bitCount: number): NumberTypeName {
  return (
    FLAGS_TYPES.find(
      (type) => NUMBER_TYPES[type].byteLength * BITS_PER_BYTE >= bitCount
    ) ?? SERIES_SEQUENCE_TYPE
  );
}

// The bytes before a series' samples: the index of its first sample
export function findHeaderByteLength(characteristic: Characteristic) {
  return characteristic.kind === "series"
    ? NUMBER_TYPES[SERIES_SEQUENCE_TYPE].byteLength
    : 0;
}

export function findItemByteLength(characteristic: ItemListCharacteristic) {
  return NUMBER_TYPES[characteristic.type].byteLength;
}

export function findPrefixByteLength(characteristic: Characteristic) {
  return characteristic.kind === "number"
    ? (characteristic.prefix?.length ?? 0)
    : 0;
}

export function findMaxByteLength(characteristic: Characteristic): number {
  switch (characteristic.kind) {
    case "number":
      return (
        findPrefixByteLength(characteristic) +
        NUMBER_TYPES[characteristic.type].byteLength
      );
    case "text":
      return characteristic.maxLength;
    case "struct":
      return findStructByteLength(characteristic.fields);
    case "flags":
      return NUMBER_TYPES[findFlagsType(characteristic.bits.length)].byteLength;
    case "array":
    case "series":
      return findItemListByteLength(characteristic);
    case "enum":
      return ENUM_BYTE_LENGTH;
    default:
      return BOOL_BYTE_LENGTH;
  }
}

function findItemListByteLength(characteristic: ItemListCharacteristic) {
  return (
    findHeaderByteLength(characteristic) +
    characteristic.maxLength * findItemByteLength(characteristic)
  );
}

// Text, variable-length arrays and series can be shorter than their maximum
export function hasFixedByteLength(characteristic: Characteristic) {
  if (characteristic.kind === "text" || characteristic.kind === "series") {
    return false;
  }
  return (
    characteristic.kind !== "array" ||
    characteristic.minLength === characteristic.maxLength
  );
}

export function describeScaledNumber(value: ScaledNumber) {
  const scaledType =
    value.scale === 1 ? value.type : `${value.type} × ${value.scale}`;
  return [scaledType, value.unit].filter(Boolean).join(", ");
}

export function describeLength(characteristic: ItemListCharacteristic) {
  return characteristic.kind === "array" &&
    characteristic.minLength === characteristic.maxLength
    ? `${characteristic.maxLength}`
    : `up to ${characteristic.maxLength}`;
}

export function describeType(characteristic: Characteristic) {
  if (characteristic.kind === "number") {
    const scaledNumber = describeScaledNumber(characteristic);
    return characteristic.isMedicalFloat
      ? scaledNumber.replace(characteristic.type, MEDICAL_FLOAT_NAME)
      : scaledNumber;
  }
  if (characteristic.kind === "text") {
    return `${characteristic.isSecret ? "secret" : "string"}, up to ${characteristic.maxLength} bytes`;
  }
  if (characteristic.kind === "struct") {
    return `struct, ${findStructByteLength(characteristic.fields)} bytes`;
  }
  if (characteristic.kind === "enum") {
    return `enum: ${characteristic.values.join(", ")}`;
  }
  if (characteristic.kind === "flags") {
    return `flags: ${characteristic.bits.join(", ")}`;
  }
  if (characteristic.kind === "array") {
    return `array of ${describeLength(characteristic)} ${describeScaledNumber(characteristic)}`;
  }
  if (characteristic.kind === "series") {
    return `series of ${describeLength(characteristic)} ${describeScaledNumber(characteristic)}, every ${characteristic.interval} ms`;
  }
  if (characteristic.kind === "command") {
    return characteristic.isConfirmed ? "confirmed command" : "command";
  }
  return characteristic.kind;
}

export function formatShortUuid(shortUuid: number) {
  return `0x${shortUuid.toString(16).toUpperCase().padStart(4, "0")}`;
}

// A raw value as the bytes on the wire read in hex: -32768 in an i16 is 0x8000
export function formatRawHex(rawValue: number, type: NumberTypeName) {
  const bitCount = BITS_PER_BYTE * NUMBER_TYPES[type].byteLength;
  const unsignedValue = rawValue < 0 ? rawValue + 2 ** bitCount : rawValue;
  return `0x${unsignedValue.toString(16).toUpperCase()}`;
}

// Characteristics that share a UUID in one service are told apart by their order in it
export function findInstances(characteristics: Characteristic[]) {
  const counts = new Map<string, number>();
  return new Map(
    characteristics.map((characteristic) => {
      const address = `${characteristic.serviceName} ${characteristic.uuid}`;
      const instance = counts.get(address) ?? 0;
      counts.set(address, instance + 1);
      return [characteristic.key, instance];
    })
  );
}
