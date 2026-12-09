import { formatUuid, toCamelCase } from "./names.ts";
import {
  formatBluetoothUuid,
  isBluetoothBaseUuid,
  STANDARD_CHARACTERISTICS,
} from "./standard-characteristics.ts";
import type {
  Access,
  Characteristic,
  NumberCharacteristic,
  NumberTypeName,
  ScaledNumber,
  Security,
  StructField,
} from "./value-types.ts";
import {
  describeScaledNumber,
  findStructByteLength,
  findTypeRangeInUnit,
  MAX_ATTRIBUTE_LENGTH,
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
const SHARED_FIELDS = ["type", "access", "security", "uuid"];

export const FIELDS_BY_KIND: Record<Kind, string[]> = {
  number: [...SHARED_FIELDS, "unit", "scale", "min", "max"],
  bool: SHARED_FIELDS,
  text: [...SHARED_FIELDS, "max"],
  command: SHARED_FIELDS,
  enum: [...SHARED_FIELDS, "values"],
  struct: [...SHARED_FIELDS, "fields", "scale", "unit"],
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
      `${context.key} ${allowedValues.reason}, so its ${fieldName} must be ${allowedValues.values.join(" or ")}`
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
  characteristic: NumberCharacteristic,
  report: ReportProblem
) {
  const { key, minimum, maximum } = characteristic;
  const typeRange = findTypeRangeInUnit(characteristic);
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    report(`${key} has min ${minimum} above max ${maximum}`);
  }
  if (
    (minimum ?? typeRange.minimum) < typeRange.minimum ||
    (maximum ?? typeRange.maximum) > typeRange.maximum
  ) {
    report(
      `${key} allows ${minimum ?? typeRange.minimum} to ${maximum ?? typeRange.maximum}, but a ${describeScaledNumber(characteristic)} holds only ${typeRange.minimum} to ${typeRange.maximum}`
    );
  }
}

function readNumber(
  context: ReaderContext,
  base: Base,
  type: NumberTypeName
): NumberCharacteristic {
  const { key, fields, report } = context;
  const characteristic: NumberCharacteristic = {
    kind: "number",
    ...base,
    type,
    scale:
      fields.scale === undefined ? 1 : readScale(key, fields.scale, report),
    unit: readUnit(key, fields.unit, report),
    minimum: readNumberField(context, "min"),
    maximum: readNumberField(context, "max"),
  };
  reportRangeOutsideType(characteristic, report);
  return characteristic;
}

function readEnum(context: ReaderContext, base: Base): Characteristic {
  const { key, fields, report } = context;
  const values = Array.isArray(fields.values) ? fields.values : [];
  if (values.length === 0) {
    report(`${key} needs values, such as values: [off, eco, boost]`);
  }
  if (values.length > MAX_ENUM_VALUES) {
    report(
      `${key} has ${values.length} values; an enum is one byte, so it holds at most ${MAX_ENUM_VALUES}`
    );
  }
  const badValues = values.filter((value) => !isName(value));
  if (badValues.length > 0) {
    report(
      `${key} has values ${badValues.map((value) => JSON.stringify(value)).join(", ")}; each must be lower snake_case`
    );
  }
  if (new Set(values).size !== values.length) {
    report(`${key} lists the same value twice`);
  }
  return { kind: "enum", ...base, values: values.map(String) };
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
  reportUnknownFields(
    fieldName,
    fields,
    ["type", "scale", "unit"],
    context.report
  );
  if (fields.type === "bool") {
    return { name, kind: "bool" };
  }
  if (!Object.hasOwn(NUMBER_TYPES, String(fields.type))) {
    context.report(
      `${fieldName} has type ${JSON.stringify(fields.type)}. A field is bool or one of ${Object.keys(NUMBER_TYPES).join(", ")}`
    );
    return undefined;
  }
  return {
    name,
    kind: "number",
    type: fields.type as NumberTypeName,
    scale:
      fields.scale === undefined
        ? (defaults.scale ?? 1)
        : readScale(fieldName, fields.scale, context.report),
    unit:
      fields.unit === undefined
        ? defaults.unit
        : readUnit(fieldName, fields.unit, context.report),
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
  const byteLength = findStructByteLength(structFields);
  if (byteLength > MAX_ATTRIBUTE_LENGTH) {
    report(
      `${key} is ${byteLength} bytes; a characteristic holds at most ${MAX_ATTRIBUTE_LENGTH}`
    );
  }
  return { kind: "struct", ...base, fields: structFields };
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
    serviceName: deviceName,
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
      read: (_context, base) => ({ kind: "command", ...base }),
    },
  ],
  ["enum", { kind: "enum", defaultSecurity: "none", read: readEnum }],
  ["struct", { kind: "struct", defaultSecurity: "none", read: readStruct }],
]);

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
  return customType.read(context, base);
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
    ["standard", "access", "security", ...(isText ? ["max"] : [])],
    report
  );
  const access = readAccess(context);
  reportValuesOutside(context, "access", access, {
    values: definition.allowedAccess,
    reason: `is the SIG's ${definition.title}`,
  });
  if (access.length > 0 && !access.includes("read")) {
    report(
      `${key} is the SIG's ${definition.title}, which must be readable; add read to its access`
    );
  }
  const base: Base = {
    key,
    access,
    security: readSecurity(context, "none"),
    uuid: formatBluetoothUuid(definition.shortUuid),
    serviceName: definition.serviceName,
    standard: { title: definition.title, shortUuid: definition.shortUuid },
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
  const { kind, ...value } = definition.value;
  return { kind, ...base, ...value };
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
