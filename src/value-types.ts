export type Access = 'read' | 'write' | 'write_without_response' | 'notify' | 'indicate'

export type Security = 'none' | 'encrypted' | 'authenticated'

export type NumberTypeName = 'u8' | 'u16' | 'u32' | 'i8' | 'i16' | 'i32' | 'f32'

type NumberType = {
  cType: string
  byteLength: number
  dataViewType: string
  minimum: number
  maximum: number
  isInteger: boolean
}

const FLOAT32_MAXIMUM = 3.4028234663852886e38

export const NUMBER_TYPES: Record<NumberTypeName, NumberType> = {
  u8: { cType: 'uint8_t', byteLength: 1, dataViewType: 'Uint8', minimum: 0, maximum: 255, isInteger: true },
  u16: { cType: 'uint16_t', byteLength: 2, dataViewType: 'Uint16', minimum: 0, maximum: 65535, isInteger: true },
  u32: { cType: 'uint32_t', byteLength: 4, dataViewType: 'Uint32', minimum: 0, maximum: 4294967295, isInteger: true },
  i8: { cType: 'int8_t', byteLength: 1, dataViewType: 'Int8', minimum: -128, maximum: 127, isInteger: true },
  i16: { cType: 'int16_t', byteLength: 2, dataViewType: 'Int16', minimum: -32768, maximum: 32767, isInteger: true },
  i32: { cType: 'int32_t', byteLength: 4, dataViewType: 'Int32', minimum: -2147483648, maximum: 2147483647, isInteger: true },
  f32: { cType: 'float', byteLength: 4, dataViewType: 'Float32', minimum: -FLOAT32_MAXIMUM, maximum: FLOAT32_MAXIMUM, isInteger: false },
}

export type StandardDescription = { title: string; shortUuid: number }

type BaseCharacteristic = {
  key: string
  access: Access[]
  security: Security
  uuid: string
  serviceName: string
  standard?: StandardDescription
  line: number
}

export type ScaledNumber = { type: NumberTypeName; scale: number; unit?: string }

export type NumberCharacteristic = BaseCharacteristic & ScaledNumber & { kind: 'number'; minimum?: number; maximum?: number }

export type BoolCharacteristic = BaseCharacteristic & { kind: 'bool' }

export type TextCharacteristic = BaseCharacteristic & { kind: 'text'; isSecret: boolean; maxLength: number }

export type CommandCharacteristic = BaseCharacteristic & { kind: 'command' }

export type EnumCharacteristic = BaseCharacteristic & { kind: 'enum'; values: string[] }

export type StructField = { name: string } & (({ kind: 'number' } & ScaledNumber) | { kind: 'bool' })

export type StructCharacteristic = BaseCharacteristic & { kind: 'struct'; fields: StructField[] }

export type Characteristic =
  | NumberCharacteristic
  | BoolCharacteristic
  | TextCharacteristic
  | CommandCharacteristic
  | EnumCharacteristic
  | StructCharacteristic

export type Service = { name: string; title: string; uuid: string; shortUuid?: number }

export type FirmwareUpdate = { transport: 'mcumgr'; bootloader: 'mcuboot' }

export type DeviceSchema = {
  deviceName: string
  services: Service[]
  characteristics: Characteristic[]
  firmwareUpdate?: FirmwareUpdate
}

export const SMP_SERVICE_UUID = '8d53dc1d-1db7-4cd3-868b-8a527460aa84'
export const SMP_CHARACTERISTIC_UUID = 'da2e7828-fbce-4e01-ae9e-261174997c48'

export const MAX_ATTRIBUTE_LENGTH = 512

// ATT's default MTU of 23 bytes leaves 20 for a notification until the app negotiates more
export const DEFAULT_NOTIFICATION_LENGTH = 20

const BOOL_BYTE_LENGTH = 1
const ENUM_BYTE_LENGTH = 1

export function isWritable(characteristic: Characteristic) {
  return characteristic.access.includes('write') || characteristic.access.includes('write_without_response')
}

export function isPushed(characteristic: Characteristic) {
  return characteristic.access.includes('notify') || characteristic.access.includes('indicate')
}

// Whole-number divisors print exactly (21.34), where multiplying by 0.01 can print 21.340000000000003
export function findScaleDivisor(scale: number) {
  const divisor = Math.round(1 / scale)
  return divisor > 1 && Math.abs(divisor * scale - 1) < 1e-9 ? divisor : undefined
}

export function convertToUnit(rawValue: number, scale: number) {
  const divisor = findScaleDivisor(scale)
  return divisor ? rawValue / divisor : rawValue * scale
}

export function convertToRaw(valueInUnit: number, value: ScaledNumber) {
  const divisor = findScaleDivisor(value.scale)
  const rawValue = divisor ? valueInUnit * divisor : valueInUnit / value.scale
  return NUMBER_TYPES[value.type].isInteger ? Math.round(rawValue) : rawValue
}

export function findTypeRangeInUnit(value: ScaledNumber) {
  const numberType = NUMBER_TYPES[value.type]
  return { minimum: convertToUnit(numberType.minimum, value.scale), maximum: convertToUnit(numberType.maximum, value.scale) }
}

export function findRangeInUnit(characteristic: NumberCharacteristic) {
  const typeRange = findTypeRangeInUnit(characteristic)
  return { minimum: characteristic.minimum ?? typeRange.minimum, maximum: characteristic.maximum ?? typeRange.maximum }
}

export function findFieldByteLength(field: StructField) {
  return field.kind === 'bool' ? BOOL_BYTE_LENGTH : NUMBER_TYPES[field.type].byteLength
}

export function findStructByteLength(fields: StructField[]) {
  return fields.reduce((total, field) => total + findFieldByteLength(field), 0)
}

export function findMaxByteLength(characteristic: Characteristic) {
  if (characteristic.kind === 'number') return NUMBER_TYPES[characteristic.type].byteLength
  if (characteristic.kind === 'text') return characteristic.maxLength
  if (characteristic.kind === 'struct') return findStructByteLength(characteristic.fields)
  if (characteristic.kind === 'enum') return ENUM_BYTE_LENGTH
  return BOOL_BYTE_LENGTH
}

export function describeScaledNumber(value: ScaledNumber) {
  const scaledType = value.scale === 1 ? value.type : `${value.type} × ${value.scale}`
  return [scaledType, value.unit].filter(Boolean).join(', ')
}

export function describeType(characteristic: Characteristic) {
  if (characteristic.kind === 'number') return describeScaledNumber(characteristic)
  if (characteristic.kind === 'text') return `${characteristic.isSecret ? 'secret' : 'string'}, up to ${characteristic.maxLength} bytes`
  if (characteristic.kind === 'struct') return `struct, ${findStructByteLength(characteristic.fields)} bytes`
  if (characteristic.kind === 'enum') return `enum: ${characteristic.values.join(', ')}`
  return characteristic.kind
}

export function formatShortUuid(shortUuid: number) {
  return `0x${shortUuid.toString(16).toUpperCase().padStart(4, '0')}`
}
