import { type ErrorCode, isMap, isScalar, LineCounter, parseDocument, type Node } from 'yaml'
import { type Fields, isFields, isName, readCharacteristic, readUuid, reportUnknownFields, type ReportProblem } from './characteristic-reader.ts'
import { formatUuid, toCamelCase, toPascalCase } from './names.ts'
import { formatBluetoothUuid, STANDARD_SERVICES } from './standard-characteristics.ts'
import {
  type Characteristic,
  DEFAULT_NOTIFICATION_LENGTH,
  type DeviceSchema,
  findMaxByteLength,
  type FirmwareUpdate,
  isPushed,
  type Service,
} from './value-types.ts'

export type SchemaProblem = { line: number; message: string }

export type ParsedSchema = { schema?: DeviceSchema; problems: SchemaProblem[]; warnings: SchemaProblem[] }

const FIRMWARE_UPDATE_KEY = 'dfu'
const SERVICE_KEY = 'service'
const EXAMPLE_LINE = 'battery: { type: u8, unit: "%", access: [read, notify] }'

const YAML_ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  DUPLICATE_KEY: 'This name is already used above. Give each characteristic its own name',
}

function readFirmwareUpdate(fields: Fields, report: ReportProblem): FirmwareUpdate {
  reportUnknownFields(FIRMWARE_UPDATE_KEY, fields, ['transport', 'bootloader'], report)
  if (fields.transport !== 'mcumgr') report(`${FIRMWARE_UPDATE_KEY} needs transport: mcumgr, the transport the compiler supports`)
  if (fields.bootloader !== 'mcuboot') report(`${FIRMWARE_UPDATE_KEY} needs bootloader: mcuboot, the bootloader the compiler supports`)
  return { transport: 'mcumgr', bootloader: 'mcuboot' }
}

function readServiceUuid(fields: Fields, report: ReportProblem) {
  reportUnknownFields(SERVICE_KEY, fields, ['uuid'], report)
  if (fields.uuid !== undefined) return readUuid(SERVICE_KEY, fields.uuid, report)
  report(`${SERVICE_KEY} needs a uuid, such as service: { uuid: "6e400001-b5a3-f393-e0a9-e50e24dcca9e" }`)
  return undefined
}

function listServices(characteristics: Characteristic[], deviceName: string, customServiceUuid: string): Service[] {
  const serviceNames = [...new Set(characteristics.map((characteristic) => characteristic.serviceName))]
  return serviceNames
    .map((name) => {
      const standardService = STANDARD_SERVICES[name]
      return standardService
        ? { name, title: standardService.title, uuid: formatBluetoothUuid(standardService.shortUuid), shortUuid: standardService.shortUuid }
        : { name, title: toPascalCase(deviceName), uuid: customServiceUuid }
    })
    .sort((first, second) => Number(first.name !== deviceName) - Number(second.name !== deviceName))
}

function findReusedUuids(characteristics: Characteristic[], serviceUuid: string): SchemaProblem[] {
  const keysByUuid = new Map<string, string>()
  return characteristics.flatMap((characteristic) => {
    const earlierKey = characteristic.uuid === serviceUuid ? SERVICE_KEY : keysByUuid.get(characteristic.uuid)
    keysByUuid.set(characteristic.uuid, characteristic.key)
    if (!earlierKey) return []
    const message = characteristic.standard
      ? `${characteristic.key} and ${earlierKey} are both the SIG's ${characteristic.standard.title}; a device has one of each`
      : `${characteristic.key} has the same UUID as ${earlierKey}; give each its own`
    return [{ line: characteristic.line, message }]
  })
}

function warnAboutLongNotifications(characteristics: Characteristic[]): SchemaProblem[] {
  return characteristics
    .filter((characteristic) => isPushed(characteristic) && findMaxByteLength(characteristic) > DEFAULT_NOTIFICATION_LENGTH)
    .map((characteristic) => ({
      line: characteristic.line,
      message: `${characteristic.key} can be ${findMaxByteLength(characteristic)} bytes, but a notification carries ${DEFAULT_NOTIFICATION_LENGTH} until the app asks for a bigger MTU`,
    }))
}

export function parseSchema(source: string, deviceName: string): ParsedSchema {
  const lineCounter = new LineCounter()
  const document = parseDocument(source, { lineCounter, prettyErrors: false })
  const lineOf = (node: Node | null | undefined) => (node?.range ? lineCounter.linePos(node.range[0]).line : 1)
  const fail = (problems: SchemaProblem[]): ParsedSchema => ({ problems, warnings: [] })

  if (document.errors.length > 0) {
    return fail(
      document.errors.map((error) => ({ line: lineCounter.linePos(error.pos[0]).line, message: YAML_ERROR_MESSAGES[error.code] ?? error.message })),
    )
  }
  const root = document.contents
  if (!root || (isScalar(root) && (root.value === null || root.value === ''))) {
    return fail([{ line: 1, message: `The schema is empty. Add a characteristic, such as ${EXAMPLE_LINE}` }])
  }
  if (!isMap(root)) return fail([{ line: lineOf(root), message: `Write one characteristic per line, such as ${EXAMPLE_LINE}` }])

  const values = document.toJS() as Record<string, unknown>
  const problems: SchemaProblem[] = []
  const characteristics: Characteristic[] = []
  const keysByClientName = new Map<string, string>()
  let firmwareUpdate: FirmwareUpdate | undefined
  let serviceUuid = formatUuid(deviceName)

  for (const pair of root.items) {
    const line = lineOf(pair.key as Node)
    const report = (message: string) => problems.push({ line, message })
    const key = isScalar(pair.key) ? String(pair.key.value) : ''
    const fields = values[key]
    if (!isName(key)) {
      report(`"${key}" must be lower snake_case, starting with a letter, such as battery_level`)
    } else if (!isFields(fields)) {
      report(`${key} needs its fields in braces, such as ${key}: { type: u8, access: [read] }`)
    } else if (key === FIRMWARE_UPDATE_KEY) {
      firmwareUpdate = readFirmwareUpdate(fields, report)
    } else if (key === SERVICE_KEY) {
      serviceUuid = readServiceUuid(fields, report) ?? serviceUuid
    } else {
      const clientName = toCamelCase(key)
      const clashingKey = keysByClientName.get(clientName)
      if (clashingKey) report(`${key} and ${clashingKey} are both ${clientName} in TypeScript; rename one`)
      keysByClientName.set(clientName, key)
      const characteristic = readCharacteristic(key, fields, line, deviceName, report)
      if (characteristic) characteristics.push(characteristic)
    }
  }
  problems.push(...findReusedUuids(characteristics, serviceUuid))

  if (problems.length > 0) return fail(problems.sort((first, second) => first.line - second.line))
  return {
    schema: { deviceName, services: listServices(characteristics, deviceName, serviceUuid), characteristics, firmwareUpdate },
    problems,
    warnings: warnAboutLongNotifications(characteristics),
  }
}
