export type Access = 'read' | 'write' | 'notify'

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

type BaseCharacteristic = { key: string; access: Access[]; line: number }

export type NumberCharacteristic = BaseCharacteristic & {
  kind: 'number'
  type: NumberTypeName
  unit?: string
  scale: number
  minimum?: number
  maximum?: number
}

export type BoolCharacteristic = BaseCharacteristic & { kind: 'bool' }

export type TextCharacteristic = BaseCharacteristic & { kind: 'text'; isSecret: boolean; maxLength: number }

export type CommandCharacteristic = BaseCharacteristic & { kind: 'command' }

export type Characteristic = NumberCharacteristic | BoolCharacteristic | TextCharacteristic | CommandCharacteristic

export type FirmwareUpdate = { transport: 'mcumgr'; bootloader: 'mcuboot' }

export type DeviceSchema = { deviceName: string; characteristics: Characteristic[]; firmwareUpdate?: FirmwareUpdate }

export const SMP_SERVICE_UUID = '8d53dc1d-1db7-4cd3-868b-8a527460aa84'
export const SMP_CHARACTERISTIC_UUID = 'da2e7828-fbce-4e01-ae9e-261174997c48'

export const MAX_ATTRIBUTE_LENGTH = 512

// Whole-number divisors print exactly (21.34), where multiplying by 0.01 can print 21.340000000000003
export function findScaleDivisor(scale: number) {
  const divisor = Math.round(1 / scale)
  return divisor > 1 && Math.abs(divisor * scale - 1) < 1e-9 ? divisor : undefined
}

export function convertToUnit(rawValue: number, scale: number) {
  const divisor = findScaleDivisor(scale)
  return divisor ? rawValue / divisor : rawValue * scale
}

export function convertToRaw(valueInUnit: number, characteristic: NumberCharacteristic) {
  const divisor = findScaleDivisor(characteristic.scale)
  const rawValue = divisor ? valueInUnit * divisor : valueInUnit / characteristic.scale
  return NUMBER_TYPES[characteristic.type].isInteger ? Math.round(rawValue) : rawValue
}

export function findRangeInUnit(characteristic: NumberCharacteristic) {
  const numberType = NUMBER_TYPES[characteristic.type]
  return {
    minimum: characteristic.minimum ?? convertToUnit(numberType.minimum, characteristic.scale),
    maximum: characteristic.maximum ?? convertToUnit(numberType.maximum, characteristic.scale),
  }
}

export function describeType(characteristic: Characteristic) {
  if (characteristic.kind === 'number') {
    const scaledType = characteristic.scale === 1 ? characteristic.type : `${characteristic.type} × ${characteristic.scale}`
    return [scaledType, characteristic.unit].filter(Boolean).join(', ')
  }
  if (characteristic.kind === 'text') return `${characteristic.isSecret ? 'secret' : 'string'}, up to ${characteristic.maxLength} bytes`
  return characteristic.kind
}
