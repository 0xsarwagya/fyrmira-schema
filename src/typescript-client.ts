import { formatUuid, nameValueInUnit, toCamelCase, toPascalCase } from './names.ts'
import {
  type Characteristic,
  type DeviceSchema,
  findRangeInUnit,
  findScaleDivisor,
  NUMBER_TYPES,
  type NumberCharacteristic,
  SMP_CHARACTERISTIC_UUID,
  SMP_SERVICE_UUID,
} from './value-types.ts'

type ValueCharacteristic = Exclude<Characteristic, { kind: 'command' }>

const TYPESCRIPT_TYPES = { number: 'number', bool: 'boolean', text: 'string' }

const HELPERS = {
  numberWrite: [
    'function assertInRange(name: string, value: number, minimum: number, maximum: number) {',
    '  if (!(value >= minimum && value <= maximum)) throw new RangeError(`${name} must be from ${minimum} to ${maximum}, got ${value}`)',
    '}',
    '',
    'function encodeNumber(byteLength: number, setValue: (view: DataView) => void) {',
    '  const view = new DataView(new ArrayBuffer(byteLength))',
    '  setValue(view)',
    '  return new Uint8Array(view.buffer)',
    '}',
    '',
  ],
  textWrite: [
    'const textEncoder = new TextEncoder()',
    '',
    'function encodeText(name: string, text: string, maxLength: number) {',
    '  const bytes = textEncoder.encode(text)',
    '  if (bytes.length > maxLength) throw new RangeError(`${name} must be at most ${maxLength} bytes, got ${bytes.length}`)',
    '  return bytes',
    '}',
    '',
  ],
  textRead: ['const textDecoder = new TextDecoder()', ''],
}

function formatEndianness(characteristic: NumberCharacteristic) {
  return NUMBER_TYPES[characteristic.type].byteLength > 1 ? ', true' : ''
}

function formatDecode(characteristic: ValueCharacteristic) {
  if (characteristic.kind === 'bool') return 'view.getUint8(0) !== 0'
  if (characteristic.kind === 'text') return 'textDecoder.decode(view)'
  const rawValue = `view.get${NUMBER_TYPES[characteristic.type].dataViewType}(0${formatEndianness(characteristic)})`
  if (characteristic.scale === 1) return rawValue
  const divisor = findScaleDivisor(characteristic.scale)
  return divisor ? `${rawValue} / ${divisor}` : `${rawValue} * ${characteristic.scale}`
}

function formatRawNumber(characteristic: NumberCharacteristic, parameterName: string) {
  const divisor = findScaleDivisor(characteristic.scale)
  const scaled = characteristic.scale === 1 ? parameterName : divisor ? `${parameterName} * ${divisor}` : `${parameterName} / ${characteristic.scale}`
  return NUMBER_TYPES[characteristic.type].isInteger ? `Math.round(${scaled})` : scaled
}

function formatEncode(characteristic: ValueCharacteristic, parameterName: string) {
  if (characteristic.kind === 'bool') return `Uint8Array.of(${parameterName} ? 1 : 0)`
  if (characteristic.kind === 'text') return `encodeText('${characteristic.key}', ${parameterName}, ${characteristic.maxLength})`
  const { byteLength, dataViewType } = NUMBER_TYPES[characteristic.type]
  return `encodeNumber(${byteLength}, (view) => view.set${dataViewType}(0, ${formatRawNumber(characteristic, parameterName)}${formatEndianness(characteristic)}))`
}

function formatWrite(characteristic: ValueCharacteristic, clientName: string, parameter: string, parameterName: string) {
  const write = `transport.write(uuids.${clientName}, ${formatEncode(characteristic, parameterName)})`
  if (characteristic.kind !== 'number') return [`      write: (${parameter}) => ${write},`]
  const { minimum, maximum } = findRangeInUnit(characteristic)
  return [
    `      write: (${parameter}) => {`,
    `        assertInRange('${characteristic.key}', ${parameterName}, ${minimum}, ${maximum})`,
    `        return ${write}`,
    '      },',
  ]
}

function formatMember(characteristic: Characteristic) {
  const clientName = toCamelCase(characteristic.key)
  if (characteristic.kind === 'command') return [`    ${clientName}: () => transport.write(uuids.${clientName}, Uint8Array.of(1)),`]
  const parameterName = toCamelCase(nameValueInUnit(characteristic))
  const parameter = `${parameterName}: ${TYPESCRIPT_TYPES[characteristic.kind]}`
  const decode = formatDecode(characteristic)
  const { access } = characteristic
  return [
    `    ${clientName}: {`,
    ...(access.includes('read') ? [`      read: () => transport.read(uuids.${clientName}).then((view) => ${decode}),`] : []),
    ...(access.includes('notify') ? [`      subscribe: (listener: (${parameter}) => void) => transport.subscribe(uuids.${clientName}, (view) => listener(${decode})),`] : []),
    ...(access.includes('write') ? formatWrite(characteristic, clientName, parameter, parameterName) : []),
    '    },',
  ]
}

function selectHelpers(characteristics: Characteristic[]) {
  const isWritten = (kind: Characteristic['kind']) => characteristics.some((characteristic) => characteristic.kind === kind && characteristic.access.includes('write'))
  const isTextRead = characteristics.some((characteristic) => characteristic.kind === 'text' && characteristic.access.some((access) => access !== 'write'))
  return [...(isWritten('number') ? HELPERS.numberWrite : []), ...(isWritten('text') ? HELPERS.textWrite : []), ...(isTextRead ? HELPERS.textRead : [])]
}

export function generateTypeScriptClient(schema: DeviceSchema, schemaFileName: string) {
  const { deviceName, characteristics, firmwareUpdate } = schema
  const typeName = toPascalCase(deviceName)
  const constantPrefix = deviceName.toUpperCase()
  const firmwareUpdateLines = firmwareUpdate
    ? [
        `export const ${constantPrefix}_FIRMWARE_UPDATE = {`,
        "  transport: 'mcumgr',",
        "  bootloader: 'mcuboot',",
        `  serviceUuid: '${SMP_SERVICE_UUID}',`,
        `  characteristicUuid: '${SMP_CHARACTERISTIC_UUID}',`,
        '} as const',
        '',
      ]
    : []
  return [
    `// Generated by the Fyrmira schema compiler from ${schemaFileName}. Change the schema and regenerate; don't edit this file.`,
    '',
    `export interface ${typeName}Transport {`,
    '  read(characteristicUuid: string): Promise<DataView>',
    '  write(characteristicUuid: string, value: Uint8Array): Promise<void>',
    '  subscribe(characteristicUuid: string, listener: (value: DataView) => void): Promise<() => void>',
    '}',
    '',
    `export const ${constantPrefix}_SERVICE_UUID = '${formatUuid(deviceName)}'`,
    '',
    `export const ${constantPrefix}_CHARACTERISTIC_UUIDS = {`,
    ...characteristics.map((characteristic) => `  ${toCamelCase(characteristic.key)}: '${formatUuid(`${deviceName}.${characteristic.key}`)}',`),
    '} as const',
    '',
    ...firmwareUpdateLines,
    ...selectHelpers(characteristics),
    `export function create${typeName}(transport: ${typeName}Transport) {`,
    `  const uuids = ${constantPrefix}_CHARACTERISTIC_UUIDS`,
    '  return {',
    ...characteristics.flatMap(formatMember),
    '  }',
    '}',
    '',
    `export type ${typeName} = ReturnType<typeof create${typeName}>`,
    '',
  ].join('\n')
}
