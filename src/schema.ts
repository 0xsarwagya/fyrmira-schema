import { type ErrorCode, isMap, isScalar, LineCounter, parseDocument, type Node } from 'yaml'
import { toCamelCase } from './names.ts'
import {
  type Access,
  type Characteristic,
  convertToUnit,
  type DeviceSchema,
  type FirmwareUpdate,
  MAX_ATTRIBUTE_LENGTH,
  NUMBER_TYPES,
  type NumberCharacteristic,
  type NumberTypeName,
} from './value-types.ts'

export type SchemaProblem = { line: number; message: string }

type Fields = Record<string, unknown>
type ReportProblem = (message: string) => void
type Kind = Characteristic['kind']

const ACCESS_VALUES: readonly string[] = ['read', 'write', 'notify']
const KEY_PATTERN = /^[a-z][a-z0-9_]*$/
const FIRMWARE_UPDATE_KEY = 'dfu'
const EXAMPLE_LINE = 'battery: { type: u8, unit: "%", access: [read, notify] }'

const YAML_ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  DUPLICATE_KEY: 'This name is already used above. Give each characteristic its own name',
}

const KIND_BY_TYPE: Record<string, Kind> = {
  bool: 'bool',
  ...Object.fromEntries(Object.keys(NUMBER_TYPES).map((typeName) => [typeName, 'number' as const])),
  string: 'text',
  secret: 'text',
  command: 'command',
}

const FIELDS_BY_KIND: Record<Kind, string[]> = {
  number: ['type', 'access', 'unit', 'scale', 'min', 'max'],
  bool: ['type', 'access'],
  text: ['type', 'access', 'max'],
  command: ['type', 'access'],
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isAccess(value: unknown): value is Access {
  return ACCESS_VALUES.includes(String(value))
}

function reportUnknownFields(key: string, fields: Fields, allowedFields: string[], report: ReportProblem) {
  for (const field of Object.keys(fields).filter((field) => !allowedFields.includes(field))) {
    report(`${key} has an unknown field "${field}". Its fields are ${allowedFields.join(', ')}`)
  }
}

function readAccess(key: string, access: unknown, report: ReportProblem): Access[] {
  if (!Array.isArray(access) || access.length === 0) {
    report(`${key} needs access, such as access: [read, notify]`)
    return []
  }
  const unknownAccess = access.filter((item) => !isAccess(item))
  if (unknownAccess.length > 0) report(`${key} has unknown access "${unknownAccess.join(', ')}". Use read, write or notify`)
  if (new Set(access).size !== access.length) report(`${key} lists the same access twice`)
  return access.filter(isAccess)
}

function reportUnlessWriteOnly(key: string, access: Access[], reason: string, report: ReportProblem) {
  if (access.some((item) => item !== 'write')) report(`${key} ${reason}, so its access must be [write]`)
}

function readNumberField(key: string, fields: Fields, field: string, report: ReportProblem) {
  const value = fields[field]
  if (value === undefined || isFiniteNumber(value)) return value
  report(`${key} has ${field} ${JSON.stringify(value)}, which must be a number`)
  return undefined
}

function reportRangeOutsideType(characteristic: NumberCharacteristic, report: ReportProblem) {
  const { key, type, scale, minimum, maximum } = characteristic
  const typeMinimum = convertToUnit(NUMBER_TYPES[type].minimum, scale)
  const typeMaximum = convertToUnit(NUMBER_TYPES[type].maximum, scale)
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) report(`${key} has min ${minimum} above max ${maximum}`)
  const scaledType = scale === 1 ? type : `${type} × ${scale}`
  if ((minimum ?? typeMinimum) < typeMinimum || (maximum ?? typeMaximum) > typeMaximum) {
    report(`${key} allows ${minimum ?? typeMinimum} to ${maximum ?? typeMaximum}, but a ${scaledType} holds only ${typeMinimum} to ${typeMaximum}`)
  }
}

function readNumber(key: string, type: NumberTypeName, fields: Fields, base: { access: Access[]; line: number }, report: ReportProblem) {
  const scale = fields.scale ?? 1
  const isScaleValid = isFiniteNumber(scale) && scale > 0
  if (!isScaleValid) report(`${key} has scale ${JSON.stringify(scale)}, which must be a number above 0, such as 0.01`)
  if (fields.unit !== undefined && typeof fields.unit !== 'string') report(`${key} needs its unit in quotes, such as unit: "°C"`)
  const characteristic: NumberCharacteristic = {
    kind: 'number',
    key,
    type,
    ...base,
    unit: typeof fields.unit === 'string' ? fields.unit : undefined,
    scale: isScaleValid ? scale : 1,
    minimum: readNumberField(key, fields, 'min', report),
    maximum: readNumberField(key, fields, 'max', report),
  }
  reportRangeOutsideType(characteristic, report)
  return characteristic
}

function readText(key: string, typeName: string, fields: Fields, base: { access: Access[]; line: number }, report: ReportProblem) {
  const isSecret = typeName === 'secret'
  const maxLength = fields.max
  const isMaxLengthValid = Number.isInteger(maxLength) && Number(maxLength) >= 1 && Number(maxLength) <= MAX_ATTRIBUTE_LENGTH
  if (!isMaxLengthValid) report(`${key} needs max, its longest length in bytes from 1 to ${MAX_ATTRIBUTE_LENGTH}, such as max: 32`)
  if (isSecret) reportUnlessWriteOnly(key, base.access, 'is a secret and is never read back', report)
  return { kind: 'text' as const, key, ...base, isSecret, maxLength: isMaxLengthValid ? Number(maxLength) : 1 }
}

function readCharacteristic(key: string, fields: Fields, line: number, report: ReportProblem): Characteristic | undefined {
  const typeName = fields.type
  if (typeName === undefined) {
    report(`${key} has no type. Add one, such as type: u8`)
    return undefined
  }
  const kind = KIND_BY_TYPE[String(typeName)]
  if (!kind) {
    report(`${key} has an unknown type "${typeName}". Use ${Object.keys(KIND_BY_TYPE).join(', ')}`)
    return undefined
  }
  reportUnknownFields(key, fields, FIELDS_BY_KIND[kind], report)
  const base = { access: readAccess(key, fields.access, report), line }
  if (kind === 'number') return readNumber(key, typeName as NumberTypeName, fields, base, report)
  if (kind === 'text') return readText(key, String(typeName), fields, base, report)
  if (kind === 'command') reportUnlessWriteOnly(key, base.access, 'is a command', report)
  return { kind, key, ...base }
}

function readFirmwareUpdate(fields: Fields, report: ReportProblem): FirmwareUpdate {
  reportUnknownFields(FIRMWARE_UPDATE_KEY, fields, ['transport', 'bootloader'], report)
  if (fields.transport !== 'mcumgr') report(`${FIRMWARE_UPDATE_KEY} needs transport: mcumgr, the transport the compiler supports`)
  if (fields.bootloader !== 'mcuboot') report(`${FIRMWARE_UPDATE_KEY} needs bootloader: mcuboot, the bootloader the compiler supports`)
  return { transport: 'mcumgr', bootloader: 'mcuboot' }
}

export function parseSchema(source: string, deviceName: string): { schema?: DeviceSchema; problems: SchemaProblem[] } {
  const lineCounter = new LineCounter()
  const document = parseDocument(source, { lineCounter, prettyErrors: false })
  const lineOf = (node: Node | null | undefined) => (node?.range ? lineCounter.linePos(node.range[0]).line : 1)

  if (document.errors.length > 0) {
    return {
      problems: document.errors.map((error) => ({
        line: lineCounter.linePos(error.pos[0]).line,
        message: YAML_ERROR_MESSAGES[error.code] ?? error.message,
      })),
    }
  }
  const root = document.contents
  if (!root || (isScalar(root) && (root.value === null || root.value === ''))) {
    return { problems: [{ line: 1, message: `The schema is empty. Add a characteristic, such as ${EXAMPLE_LINE}` }] }
  }
  if (!isMap(root)) return { problems: [{ line: lineOf(root), message: `Write one characteristic per line, such as ${EXAMPLE_LINE}` }] }

  const values = document.toJS() as Record<string, unknown>
  const problems: SchemaProblem[] = []
  const characteristics: Characteristic[] = []
  const keysByClientName = new Map<string, string>()
  let firmwareUpdate: FirmwareUpdate | undefined

  for (const pair of root.items) {
    const line = lineOf(pair.key as Node)
    const report = (message: string) => problems.push({ line, message })
    const key = isScalar(pair.key) ? String(pair.key.value) : ''
    const fields = values[key]
    if (!KEY_PATTERN.test(key)) {
      report(`"${key}" must be lower snake_case, starting with a letter, such as battery_level`)
    } else if (!isFields(fields)) {
      report(`${key} needs its fields in braces, such as ${key}: { type: u8, access: [read] }`)
    } else if (key === FIRMWARE_UPDATE_KEY) {
      firmwareUpdate = readFirmwareUpdate(fields, report)
    } else {
      const clientName = toCamelCase(key)
      const clashingKey = keysByClientName.get(clientName)
      if (clashingKey) report(`${key} and ${clashingKey} are both ${clientName} in TypeScript; rename one`)
      keysByClientName.set(clientName, key)
      const characteristic = readCharacteristic(key, fields, line, report)
      if (characteristic) characteristics.push(characteristic)
    }
  }

  if (problems.length > 0) return { problems }
  return { schema: { deviceName, characteristics, firmwareUpdate }, problems }
}
