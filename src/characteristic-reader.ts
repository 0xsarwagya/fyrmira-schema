import {
  MAX_MEASUREMENT_SECONDS,
  MAX_UNCERTAINTY_PERCENT,
  MEASUREMENT_APPLICATIONS,
  SAMPLING_FUNCTIONS,
  UNCERTAINTY_STEP_PERCENT,
} from "./descriptors.ts";
import { formatUuid, toCamelCase } from "./names.ts";
import type { StandardCharacteristic } from "./standard-characteristics.ts";
import {
  ENVIRONMENTAL_SENSING,
  formatBluetoothUuid,
  isBluetoothBaseUuid,
  STANDARD_CHARACTERISTICS,
  STANDARD_SERVICES,
} from "./standard-characteristics.ts";
import type {
  Access,
  Characteristic,
  LimitedNumber,
  Measurement,
  NumberTypeName,
  ScaledNumber,
  Security,
  StructField,
} from "./value-types.ts";
import {
  describeScaledNumber,
  findMaxByteLength,
  findTypeRangeInUnit,
  MAX_ATTRIBUTE_LENGTH,
  MAX_FLAGS,
  NUMBER_TYPES,
} from "./value-types.ts";

export type Fields = Record<string, unknown>;
export type ReportProblem = (message: string) => void;

type Kind = Characteristic["kind"];
type Base = Omit<Characteristic, "kind">;
interface ReaderContext {
  fields: Fields;
  key: string;
  report: ReportProblem;
}

export const ACCESS_VALUES: readonly Access[] = [
  "read",
  "write",
  "write_without_response",
  "notify",
  "indicate",
];
export const SECURITY_VALUES: readonly Security[] = [
  "none",
  "encrypted",
  "authenticated",
];
export const NAME_PATTERN = /^[a-z][a-z0-9_]*$/u;
export const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;
export const MAX_ENUM_VALUES = 256;
export const MAX_DESCRIPTION_LENGTH = 100;
export const STRUCT_FIELD_FIELDS = ["type", "scale", "unit", "min", "max"];
export const MEASUREMENT_FIELDS = [
  "application",
  "sampling",
  "period",
  "update_interval",
  "uncertainty",
];
const SHARED_FIELDS = [
  "type",
  "access",
  "security",
  "uuid",
  "service",
  "description",
];
const NUMBER_FIELDS = ["unit", "scale", "min", "max"];
const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

export const FIELDS_BY_KIND: Record<Kind, string[]> = {
  number: [...SHARED_FIELDS, ...NUMBER_FIELDS],
  bool: SHARED_FIELDS,
  text: [...SHARED_FIELDS, "max"],
  command: [...SHARED_FIELDS, "confirm"],
  enum: [...SHARED_FIELDS, "values"],
  struct: [...SHARED_FIELDS, "fields", "scale", "unit"],
  flags: [...SHARED_FIELDS, "bits"],
  array: [...SHARED_FIELDS, ...NUMBER_FIELDS, "items", "length", "max_length"],
  series: [
    ...SHARED_FIELDS,
    "unit",
    "scale",
    "items",
    "max_length",
    "interval",
  ],
};

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isName(value: unknown): value is string {
  return typeof value === "string" && NAME_PATTERN.test(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isAccess(value: unknown): value is Access {
  return ACCESS_VALUES.includes(value as Access);
}

export function reportUnknownFields(
  name: string,
  fields: Fields,
  allowedFields: string[],
  report: ReportProblem
) {
  const unknownFields = Object.keys(fields).filter(
    (field) => !allowedFields.includes(field)
  );
  for (const unknownField of unknownFields) {
    report(
      `${name} has an unknown field "${unknownField}". Its fields are ${allowedFields.join(", ")}`
    );
  }
}

export function readUuid(name: string, value: unknown, report: ReportProblem) {
  const uuid = String(value).toLowerCase();
  if (!UUID_PATTERN.test(String(value))) {
    report(
      `${name} has uuid ${JSON.stringify(value)}, which must be a 128-bit UUID in quotes, such as "6e400001-b5a3-f393-e0a9-e50e24dcca9e"`
    );
  } else if (isBluetoothBaseUuid(uuid)) {
    report(
      `${name} has a Bluetooth SIG UUID; use standard: for SIG characteristics and a 128-bit UUID of your own for the rest`
    );
  }
  return uuid;
}

function readAccess({ key, fields, report }: ReaderContext): Access[] {
  const { access } = fields;
  if (!Array.isArray(access) || access.length === 0) {
    report(`${key} needs access, such as access: [read, notify]`);
    return [];
  }
  const unknownAccess = access.filter((item) => !isAccess(item));
  if (unknownAccess.length > 0) {
    report(
      `${key} has unknown access "${unknownAccess.join(", ")}". Use ${ACCESS_VALUES.join(", ")}`
    );
  }
  if (new Set(access).size !== access.length) {
    report(`${key} lists the same access twice`);
  }
  return access.filter(isAccess);
}

function readSecurity(
  { key, fields, report }: ReaderContext,
  defaultSecurity: Security
): Security {
  const { security = defaultSecurity } = fields;
  if (SECURITY_VALUES.includes(security as Security)) {
    return security as Security;
  }
  report(
    `${key} has security ${JSON.stringify(security)}. Use none, encrypted or authenticated`
  );
  return defaultSecurity;
}

function reportValuesOutside<Value extends string>(
  context: ReaderContext,
  fieldName: string,
  values: readonly Value[],
  allowedValues: AllowedValues<Value>
) {
  if (values.some((item) => !allowedValues.values.includes(item))) {
    context.report(
      `${context.key} ${allowedValues.reason}, so its ${fieldName} must be ${new Intl.ListFormat("en", { type: "disjunction" }).format(allowedValues.values)}`
    );
  }
}

function readNumberField(
  { key, fields, report }: ReaderContext,
  field: string
) {
  const value = fields[field];
  if (value === undefined || isFiniteNumber(value)) {
    return value;
  }
  report(
    `${key} has ${field} ${JSON.stringify(value)}, which must be a number`
  );
}

function readScale(name: string, scale: unknown, report: ReportProblem) {
  if (isFiniteNumber(scale) && scale > 0) {
    return scale;
  }
  report(
    `${name} has scale ${JSON.stringify(scale)}, which must be a number above 0, such as 0.01`
  );
  return 1;
}

function readUnit(name: string, unit: unknown, report: ReportProblem) {
  if (unit === undefined || typeof unit === "string") {
    return unit;
  }
  report(`${name} needs its unit in quotes, such as unit: "°C"`);
}

function readMaxLength({ key, fields, report }: ReaderContext) {
  const maxLength = fields.max;
  if (
    Number.isInteger(maxLength) &&
    Number(maxLength) >= 1 &&
    Number(maxLength) <= MAX_ATTRIBUTE_LENGTH
  ) {
    return Number(maxLength);
  }
  report(
    `${key} needs max, its longest length in bytes from 1 to ${MAX_ATTRIBUTE_LENGTH}, such as max: 32`
  );
  return 1;
}

function reportRangeOutsideType(
  name: string,
  value: LimitedNumber,
  report: ReportProblem
) {
  const { minimum, maximum } = value;
  const typeRange = findTypeRangeInUnit(value);
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    report(`${name} has min ${minimum} above max ${maximum}`);
  }
  if (
    (minimum ?? typeRange.minimum) < typeRange.minimum ||
    (maximum ?? typeRange.maximum) > typeRange.maximum
  ) {
    report(
      `${name} allows ${minimum ?? typeRange.minimum} to ${maximum ?? typeRange.maximum}, but a ${describeScaledNumber(value)} holds only ${typeRange.minimum} to ${typeRange.maximum}`
    );
  }
}

// The scale, unit and limits shared by a number, an array's items and a struct's fields
function readLimitedNumber(
  context: ReaderContext,
  type: NumberTypeName
): LimitedNumber {
  const { key, fields, report } = context;
  const value: LimitedNumber = {
    type,
    scale:
      fields.scale === undefined ? 1 : readScale(key, fields.scale, report),
    unit: readUnit(key, fields.unit, report),
    minimum: readNumberField(context, "min"),
    maximum: readNumberField(context, "max"),
  };
  reportRangeOutsideType(key, value, report);
  return value;
}

function readNumber(
  context: ReaderContext,
  base: Base,
  type: NumberTypeName
): Characteristic {
  return { kind: "number", ...base, ...readLimitedNumber(context, type) };
}

function readNames(
  { key, report }: ReaderContext,
  names: unknown,
  fieldName: string
) {
  const values = Array.isArray(names) ? names : [];
  const badValues = values.filter((value) => !isName(value));
  if (badValues.length > 0) {
    report(
      `${key} has ${fieldName} ${badValues.map((value) => JSON.stringify(value)).join(", ")}; each must be lower snake_case`
    );
  }
  if (new Set(values).size !== values.length) {
    report(`${key} lists the same ${fieldName} name twice`);
  }
  return values.map(String);
}

function readEnum(context: ReaderContext, base: Base): Characteristic {
  const { key, report } = context;
  const values = readNames(context, context.fields.values, "values");
  if (values.length === 0) {
    report(`${key} needs values, such as values: [off, eco, boost]`);
  }
  if (values.length > MAX_ENUM_VALUES) {
    report(
      `${key} has ${values.length} values; an enum is one byte, so it holds at most ${MAX_ENUM_VALUES}`
    );
  }
  return { kind: "enum", ...base, values };
}

function readFlags(context: ReaderContext, base: Base): Characteristic {
  const { key, report } = context;
  const bits = readNames(context, context.fields.bits, "bits");
  if (bits.length === 0) {
    report(`${key} needs bits, such as bits: [charging, low_battery, fault]`);
  }
  if (bits.length > MAX_FLAGS) {
    report(
      `${key} has ${bits.length} bits; flags hold at most ${MAX_FLAGS}, one per bit of a u32`
    );
  }
  return { kind: "flags", ...base, bits };
}

function readItemType({ key, fields, report }: ReaderContext) {
  if (Object.hasOwn(NUMBER_TYPES, String(fields.items))) {
    return fields.items as NumberTypeName;
  }
  report(
    `${key} needs items, the type of each value: one of ${Object.keys(NUMBER_TYPES).join(", ")}`
  );
  return "u8";
}

function readCount({ key, fields, report }: ReaderContext, fieldName: string) {
  const count = fields[fieldName];
  if (Number.isInteger(count) && Number(count) >= 1) {
    return Number(count);
  }
  report(
    `${key} has ${fieldName} ${JSON.stringify(count)}, which must be a whole number of items from 1`
  );
  return 1;
}

function readArray(context: ReaderContext, base: Base): Characteristic {
  const { key, fields, report } = context;
  const hasLength = fields.length !== undefined;
  if (hasLength === (fields.max_length !== undefined)) {
    report(
      `${key} needs length for a fixed number of items or max_length for up to that many, such as length: 3`
    );
  }
  const maxLength = readCount(context, hasLength ? "length" : "max_length");
  return {
    kind: "array",
    ...base,
    ...readLimitedNumber(context, readItemType(context)),
    minLength: hasLength ? maxLength : 0,
    maxLength,
  };
}

function readInterval({ key, fields, report }: ReaderContext) {
  const { interval } = fields;
  if (Number.isInteger(interval) && Number(interval) >= 1) {
    return Number(interval);
  }
  report(
    `${key} needs interval, the milliseconds between samples as a whole number, such as interval: 100`
  );
  return 1;
}

function readSeries(context: ReaderContext, base: Base): Characteristic {
  return {
    kind: "series",
    ...base,
    ...readLimitedNumber(context, readItemType(context)),
    maxLength: readCount(context, "max_length"),
    interval: readInterval(context),
  };
}

// A field written as a bare type shares the struct's scale and unit; a field in braces sets its own
function readStructField(
  context: ReaderContext,
  name: string,
  specification: unknown,
  sharedValue: Partial<ScaledNumber>
): StructField | undefined {
  const fieldName = `${context.key}.${name}`;
  const isShorthand = typeof specification === "string";
  const fields = isShorthand ? { type: specification } : specification;
  const defaults = isShorthand ? sharedValue : {};
  if (!isName(name)) {
    context.report(
      `${fieldName} must be lower snake_case, starting with a letter`
    );
  }
  if (!isFields(fields)) {
    context.report(`${fieldName} needs a type, such as ${name}: i16`);
    return undefined;
  }
  reportUnknownFields(fieldName, fields, STRUCT_FIELD_FIELDS, context.report);
  if (fields.type === "bool") {
    return { name, kind: "bool" };
  }
  if (!Object.hasOwn(NUMBER_TYPES, String(fields.type))) {
    context.report(
      `${fieldName} has type ${JSON.stringify(fields.type)}. A field is bool or one of ${Object.keys(NUMBER_TYPES).join(", ")}`
    );
    return undefined;
  }
  const fieldContext = {
    key: fieldName,
    fields: { scale: defaults.scale, unit: defaults.unit, ...fields },
    report: context.report,
  };
  return {
    name,
    kind: "number",
    ...readLimitedNumber(fieldContext, fields.type as NumberTypeName),
  };
}

function readStruct(context: ReaderContext, base: Base): Characteristic {
  const { key, fields, report } = context;
  const sharedValue = {
    scale:
      fields.scale === undefined
        ? undefined
        : readScale(key, fields.scale, report),
    unit: readUnit(key, fields.unit, report),
  };
  const specifications = isFields(fields.fields)
    ? Object.entries(fields.fields)
    : [];
  if (specifications.length === 0) {
    report(`${key} needs fields, such as fields: { x: i16, y: i16, z: i16 }`);
  }
  const structFields = specifications.flatMap(
    ([name, specification]) =>
      readStructField(context, name, specification, sharedValue) ?? []
  );
  const clientNames = structFields.map((field) => toCamelCase(field.name));
  if (new Set(clientNames).size !== clientNames.length) {
    report(
      `${key} has two fields with the same name in TypeScript; rename one`
    );
  }
  return { kind: "struct", ...base, fields: structFields };
}

function readDescription({ key, fields, report }: ReaderContext) {
  const { description } = fields;
  if (description === undefined) {
    return;
  }
  if (
    typeof description === "string" &&
    description.trim().length > 0 &&
    description.length <= MAX_DESCRIPTION_LENGTH &&
    !CONTROL_CHARACTER_PATTERN.test(description)
  ) {
    return description;
  }
  report(
    `${key} needs its description as one line of up to ${MAX_DESCRIPTION_LENGTH} characters in quotes, such as description: "Room temperature"`
  );
}

function readConfirm({ key, fields, report }: ReaderContext) {
  const { confirm = false } = fields;
  if (typeof confirm === "boolean") {
    return confirm;
  }
  report(`${key} needs confirm: true or confirm: false`);
  return false;
}

function readServiceName(
  { key, fields, report }: ReaderContext,
  deviceName: string
) {
  const { service = deviceName } = fields;
  if (!isName(service)) {
    report(
      `${key} has service ${JSON.stringify(service)}, which must be lower snake_case, such as service: settings`
    );
    return deviceName;
  }
  if (STANDARD_SERVICES.has(service)) {
    report(
      `${key} has service ${service}, the name of a SIG service; use standard: for SIG characteristics and another name for your own service`
    );
  }
  return service;
}

function readCustomBase(
  context: ReaderContext,
  deviceName: string,
  line: number,
  defaultSecurity: Security
): Base {
  const { key, fields, report } = context;
  return {
    key,
    access: readAccess(context),
    security: readSecurity(context, defaultSecurity),
    uuid:
      fields.uuid === undefined
        ? formatUuid(`${deviceName}.${key}`)
        : readUuid(key, fields.uuid, report),
    serviceName: readServiceName(context, deviceName),
    description: readDescription(context),
    line,
  };
}

function readSecret(context: ReaderContext, base: Base): Characteristic {
  return {
    kind: "text",
    ...base,
    isSecret: true,
    maxLength: readMaxLength(context),
  };
}

interface AllowedValues<Value extends string> {
  reason: string;
  values: readonly Value[];
}

export interface CustomType {
  allowedAccess?: AllowedValues<Access>;
  allowedSecurity?: AllowedValues<Security>;
  defaultSecurity: Security;
  kind: Kind;
  read: (context: ReaderContext, base: Base) => Characteristic;
}

export const CUSTOM_TYPES = new Map<string, CustomType>([
  ...Object.keys(NUMBER_TYPES).map((typeName): [string, CustomType] => [
    typeName,
    {
      kind: "number",
      defaultSecurity: "none",
      read: (context, base) =>
        readNumber(context, base, typeName as NumberTypeName),
    },
  ]),
  [
    "bool",
    {
      kind: "bool",
      defaultSecurity: "none",
      read: (_context, base) => ({ kind: "bool", ...base }),
    },
  ],
  [
    "string",
    {
      kind: "text",
      defaultSecurity: "none",
      read: (context, base) => ({
        kind: "text",
        ...base,
        isSecret: false,
        maxLength: readMaxLength(context),
      }),
    },
  ],
  [
    "secret",
    {
      kind: "text",
      defaultSecurity: "encrypted",
      allowedSecurity: {
        values: ["encrypted", "authenticated"],
        reason: "is a secret",
      },
      allowedAccess: {
        values: ["write"],
        reason: "is a secret and is never read back",
      },
      read: readSecret,
    },
  ],
  [
    "command",
    {
      kind: "command",
      defaultSecurity: "none",
      allowedAccess: {
        values: ["write", "write_without_response"],
        reason: "is a command",
      },
      read: (context, base) => ({
        kind: "command",
        ...base,
        isConfirmed: readConfirm(context),
      }),
    },
  ],
  ["enum", { kind: "enum", defaultSecurity: "none", read: readEnum }],
  ["struct", { kind: "struct", defaultSecurity: "none", read: readStruct }],
  ["flags", { kind: "flags", defaultSecurity: "none", read: readFlags }],
  ["array", { kind: "array", defaultSecurity: "none", read: readArray }],
  [
    "series",
    {
      kind: "series",
      defaultSecurity: "none",
      allowedAccess: {
        values: ["read", "notify", "indicate"],
        reason: "is a series the device sends",
      },
      read: readSeries,
    },
  ],
]);

function reportTooLong(characteristic: Characteristic, report: ReportProblem) {
  const byteLength = findMaxByteLength(characteristic);
  if (byteLength > MAX_ATTRIBUTE_LENGTH) {
    report(
      `${characteristic.key} can be ${byteLength} bytes; a characteristic holds at most ${MAX_ATTRIBUTE_LENGTH}`
    );
  }
}

function readCustomCharacteristic(
  context: ReaderContext,
  deviceName: string,
  line: number
): Characteristic | undefined {
  const { key, fields, report } = context;
  if (fields.type === undefined) {
    report(
      `${key} has no type. Add one, such as type: u8, or use a SIG characteristic, such as standard: battery_level`
    );
    return undefined;
  }
  const typeName = String(fields.type);
  const customType = CUSTOM_TYPES.get(typeName);
  if (!customType) {
    report(
      `${key} has an unknown type "${typeName}". Use ${[...CUSTOM_TYPES.keys()].join(", ")}`
    );
    return undefined;
  }
  reportUnknownFields(key, fields, FIELDS_BY_KIND[customType.kind], report);
  const base = readCustomBase(
    context,
    deviceName,
    line,
    customType.defaultSecurity
  );
  if (customType.allowedSecurity) {
    reportValuesOutside(
      context,
      "security",
      [base.security],
      customType.allowedSecurity
    );
  }
  if (customType.allowedAccess) {
    reportValuesOutside(
      context,
      "access",
      base.access,
      customType.allowedAccess
    );
  }
  const characteristic = customType.read(context, base);
  reportTooLong(characteristic, report);
  return characteristic;
}

function readMeasurementName(
  { key, fields, report }: ReaderContext,
  fieldName: string,
  names: string[]
) {
  const name = fields[fieldName];
  if (names.includes(String(name))) {
    return String(name);
  }
  report(
    `${key}.measurement has ${fieldName} ${JSON.stringify(name)}. Use ${new Intl.ListFormat("en", { type: "disjunction" }).format(names)}`
  );
  return names[0];
}

function readMeasurementSeconds(
  { key, fields, report }: ReaderContext,
  fieldName: string
) {
  const seconds = fields[fieldName] ?? 0;
  if (
    Number.isInteger(seconds) &&
    Number(seconds) >= 0 &&
    Number(seconds) <= MAX_MEASUREMENT_SECONDS
  ) {
    return Number(seconds);
  }
  report(
    `${key}.measurement has ${fieldName} ${JSON.stringify(seconds)}, which must be whole seconds from 0, for not in use, to ${MAX_MEASUREMENT_SECONDS}`
  );
  return 0;
}

function readUncertainty({ key, fields, report }: ReaderContext) {
  const { uncertainty } = fields;
  if (
    uncertainty === undefined ||
    (isFiniteNumber(uncertainty) &&
      uncertainty >= 0 &&
      uncertainty <= MAX_UNCERTAINTY_PERCENT &&
      Number.isInteger(uncertainty / UNCERTAINTY_STEP_PERCENT))
  ) {
    return uncertainty;
  }
  report(
    `${key}.measurement has uncertainty ${JSON.stringify(uncertainty)}, which must be a percentage of the reported value from 0 to ${MAX_UNCERTAINTY_PERCENT} in steps of ${UNCERTAINTY_STEP_PERCENT}`
  );
}

// ES Measurement says what a sensing value measures; repeated values are told apart by it
function readMeasurement(
  context: ReaderContext,
  definition: StandardCharacteristic
): Measurement | undefined {
  const { key, fields, report } = context;
  if (fields.measurement === undefined) {
    return undefined;
  }
  if (definition.serviceName !== ENVIRONMENTAL_SENSING) {
    report(
      `${key} is the SIG's ${definition.title}; only Environmental Sensing characteristics take a measurement`
    );
    return undefined;
  }
  if (
    !isFields(fields.measurement) ||
    fields.measurement.application === undefined
  ) {
    report(
      `${key} needs its measurement in braces with an application, such as measurement: { application: outdoor }`
    );
    return undefined;
  }
  const measurementContext = { key, fields: fields.measurement, report };
  reportUnknownFields(
    `${key}.measurement`,
    fields.measurement,
    MEASUREMENT_FIELDS,
    report
  );
  return {
    application: readMeasurementName(
      measurementContext,
      "application",
      MEASUREMENT_APPLICATIONS
    ),
    sampling:
      fields.measurement.sampling === undefined
        ? "unspecified"
        : readMeasurementName(
            measurementContext,
            "sampling",
            SAMPLING_FUNCTIONS
          ),
    period: readMeasurementSeconds(measurementContext, "period"),
    updateInterval: readMeasurementSeconds(
      measurementContext,
      "update_interval"
    ),
    uncertainty: readUncertainty(measurementContext),
  };
}

function reportMissingAccess(
  context: ReaderContext,
  access: Access[],
  definition: StandardCharacteristic
) {
  const missingAccess = definition.requiredAccess.filter(
    (item) => !access.includes(item)
  );
  if (access.length > 0 && missingAccess.length > 0) {
    context.report(
      `${context.key} is the SIG's ${definition.title}, which needs ${missingAccess.join(" and ")}; add it to its access`
    );
  }
}

function readStandardCharacteristic(
  context: ReaderContext,
  line: number
): Characteristic | undefined {
  const { key, fields, report } = context;
  const definition = STANDARD_CHARACTERISTICS.get(String(fields.standard));
  if (!definition) {
    report(
      `${key} has an unknown standard "${fields.standard}". Use ${[...STANDARD_CHARACTERISTICS.keys()].join(", ")}`
    );
    return undefined;
  }
  const isText = definition.value.kind === "text";
  reportUnknownFields(
    key,
    fields,
    [
      "standard",
      "access",
      "security",
      "description",
      "measurement",
      ...(isText ? ["max"] : []),
    ],
    report
  );
  const access = readAccess(context);
  reportValuesOutside(context, "access", access, {
    values: definition.allowedAccess,
    reason: `is the SIG's ${definition.title}`,
  });
  reportMissingAccess(context, access, definition);
  const base: Base = {
    key,
    access,
    security: readSecurity(context, "none"),
    uuid: formatBluetoothUuid(definition.shortUuid),
    serviceName: definition.serviceName,
    standard: { title: definition.title, shortUuid: definition.shortUuid },
    description: readDescription(context),
    measurement: readMeasurement(context, definition),
    line,
  };
  if (definition.value.kind === "text") {
    return {
      kind: "text",
      ...base,
      isSecret: false,
      maxLength: readMaxLength(context),
    };
  }
  return { ...base, ...definition.value };
}

export function readCharacteristic(
  key: string,
  fields: Fields,
  line: number,
  deviceName: string,
  report: ReportProblem
) {
  const context = { key, fields, report };
  return fields.standard === undefined
    ? readCustomCharacteristic(context, deviceName, line)
    : readStandardCharacteristic(context, line);
}
