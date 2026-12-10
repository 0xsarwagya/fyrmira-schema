import type { CustomType } from "./characteristic-reader.ts";
import {
  ACCESS_VALUES,
  CUSTOM_TYPES,
  FIELDS_BY_KIND,
  MAX_DESCRIPTION_LENGTH,
  MAX_ENUM_VALUES,
  NAME_PATTERN,
  SECURITY_VALUES,
  UUID_PATTERN,
} from "./characteristic-reader.ts";
import {
  MAX_MEASUREMENT_SECONDS,
  MAX_UNCERTAINTY_PERCENT,
  MEASUREMENT_APPLICATIONS,
  SAMPLING_FUNCTIONS,
  UNCERTAINTY_STEP_PERCENT,
} from "./descriptors.ts";
import {
  FIRMWARE_UPDATE_KEY,
  SERVICE_KEY,
  SERVICES_KEY,
  SUPPORTED_FIRMWARE_UPDATE,
} from "./schema.ts";
import type { StandardCharacteristic } from "./standard-characteristics.ts";
import {
  ENVIRONMENTAL_SENSING,
  STANDARD_CHARACTERISTICS,
  STANDARD_SERVICES,
} from "./standard-characteristics.ts";
import type { Access, Characteristic, Security } from "./value-types.ts";
import {
  MAX_ATTRIBUTE_LENGTH,
  MAX_FLAGS,
  NUMBER_TYPES,
} from "./value-types.ts";

type JsonSchema = Record<string, unknown>;

const STRUCT_FIELD_TYPES = ["bool", ...Object.keys(NUMBER_TYPES)];
const NAME = { type: "string", pattern: NAME_PATTERN.source };
const UUID = {
  description: "A 128-bit UUID the device already ships with, in quotes",
  type: "string",
  pattern: UUID_PATTERN.source,
};
const SCALE = {
  description: "What one raw step is worth in the unit, such as 0.01",
  type: "number",
  exclusiveMinimum: 0,
};
const UNIT = {
  description: 'The unit after scaling, in quotes, such as "°C"',
  type: "string",
};
const TEXT_MAX = {
  description: "The longest length in bytes",
  type: "integer",
  minimum: 1,
  maximum: MAX_ATTRIBUTE_LENGTH,
};
const MIN = {
  description: "The lowest value the app may write, in the unit",
  type: "number",
};
const MAX = {
  description: "The highest value the app may write, in the unit",
  type: "number",
};
const ITEM_COUNT = { type: "integer", minimum: 1 };
const DESCRIPTION = {
  description:
    "One line that names the value in generic Bluetooth apps (the 0x2901 descriptor) and in the docs",
  type: "string",
  minLength: 1,
  maxLength: MAX_DESCRIPTION_LENGTH,
};

const MEASUREMENT_SECONDS = {
  type: "integer",
  minimum: 0,
  maximum: MAX_MEASUREMENT_SECONDS,
};
const MEASUREMENT = {
  description:
    "What this value measures, sent in an ES Measurement descriptor (0x290C); a repeated characteristic needs one, different for each",
  type: "object",
  required: ["application"],
  additionalProperties: false,
  properties: {
    application: {
      description: "Where or what the value is measured",
      enum: MEASUREMENT_APPLICATIONS,
    },
    sampling: {
      description: "How samples become the value",
      enum: SAMPLING_FUNCTIONS,
    },
    period: {
      description: "The seconds the value covers; 0 means not in use",
      ...MEASUREMENT_SECONDS,
    },
    update_interval: {
      description: "The seconds between updates; 0 means not in use",
      ...MEASUREMENT_SECONDS,
    },
    uncertainty: {
      description:
        "The maximum error, in percent of the reported value rather than its unit: ±0.5 °C at 25 °C is 2",
      type: "number",
      minimum: 0,
      maximum: MAX_UNCERTAINTY_PERCENT,
      multipleOf: UNCERTAINTY_STEP_PERCENT,
    },
  },
};

const STRUCT_FIELD = {
  oneOf: [
    {
      description: "Shares the struct's scale and unit",
      enum: STRUCT_FIELD_TYPES,
    },
    {
      description: "Sets its own scale and unit",
      type: "object",
      required: ["type"],
      additionalProperties: false,
      properties: {
        type: { enum: STRUCT_FIELD_TYPES },
        scale: SCALE,
        unit: UNIT,
        min: MIN,
        max: MAX,
      },
    },
  ],
};

const FIELD_SCHEMAS: Record<string, JsonSchema> = {
  confirm: {
    description:
      "For a command that can't be undone, such as a factory reset: the phone reads a fresh challenge and writes it back to run it",
    type: "boolean",
  },
  uuid: UUID,
  unit: UNIT,
  scale: SCALE,
  min: MIN,
  max: MAX,
  description: DESCRIPTION,
  service: {
    description:
      "Puts the value in another service of your own, named here; leave it out for the device's main service",
    ...NAME,
    not: { enum: [...STANDARD_SERVICES.keys()] },
  },
  bits: {
    description: "The name of each bit, lowest first",
    type: "array",
    minItems: 1,
    maxItems: MAX_FLAGS,
    uniqueItems: true,
    items: NAME,
  },
  items: {
    description: "The type of each value",
    enum: Object.keys(NUMBER_TYPES),
  },
  length: { description: "Always this many values", ...ITEM_COUNT },
  max_length: { description: "Up to this many values", ...ITEM_COUNT },
  interval: {
    description: "The milliseconds between samples",
    ...ITEM_COUNT,
  },
  values: {
    description: "The names the enum's byte stands for, in order",
    type: "array",
    minItems: 1,
    maxItems: MAX_ENUM_VALUES,
    uniqueItems: true,
    items: NAME,
  },
  fields: {
    description: "The struct's members in order, such as { x: i16, y: i16 }",
    type: "object",
    minProperties: 1,
    propertyNames: NAME,
    additionalProperties: STRUCT_FIELD,
  },
};
const TEXT_FIELD_SCHEMAS: Record<string, JsonSchema> = {
  ...FIELD_SCHEMAS,
  max: TEXT_MAX,
};

const REQUIRED_FIELDS_BY_KIND: Partial<
  Record<Characteristic["kind"], string[]>
> = {
  text: ["max"],
  enum: ["values"],
  struct: ["fields"],
  flags: ["bits"],
  array: ["items"],
  series: ["items", "max_length", "interval"],
};
const ARRAY_LENGTH_CHOICE = {
  oneOf: [{ required: ["length"] }, { required: ["max_length"] }],
};

function describeAccess(allowedAccess: readonly Access[]): JsonSchema {
  return {
    description: "What the phone and the device can do with the value",
    type: "array",
    minItems: 1,
    uniqueItems: true,
    items: { enum: allowedAccess },
  };
}

function describeSecurity(allowedSecurity: readonly Security[]): JsonSchema {
  return {
    description: "How the phone must pair before it can use the value",
    enum: allowedSecurity,
  };
}

function describeCustomType([typeName, customType]: [
  string,
  CustomType,
]): JsonSchema {
  const fieldSchemas =
    customType.kind === "text" ? TEXT_FIELD_SCHEMAS : FIELD_SCHEMAS;
  const fieldNames = FIELDS_BY_KIND[customType.kind];
  return {
    if: { required: ["type"], properties: { type: { const: typeName } } },
    then: {
      required: REQUIRED_FIELDS_BY_KIND[customType.kind] ?? [],
      ...(customType.kind === "array" && ARRAY_LENGTH_CHOICE),
      additionalProperties: false,
      properties: {
        ...Object.fromEntries(
          fieldNames.map((fieldName) => [fieldName, fieldSchemas[fieldName]])
        ),
        type: { const: typeName },
        access: describeAccess(
          customType.allowedAccess?.values ?? ACCESS_VALUES
        ),
        security: describeSecurity(
          customType.allowedSecurity?.values ?? SECURITY_VALUES
        ),
      },
    },
  };
}

function describeStandardCharacteristic([standardName, definition]: [
  string,
  StandardCharacteristic,
]): JsonSchema {
  const isText = definition.value.kind === "text";
  return {
    if: {
      required: ["standard"],
      properties: { standard: { const: standardName } },
    },
    then: {
      description: `The Bluetooth SIG's ${definition.title}`,
      required: isText ? ["max"] : [],
      additionalProperties: false,
      properties: {
        standard: { const: standardName },
        access: {
          ...describeAccess(definition.allowedAccess),
          allOf: definition.requiredAccess.map((access) => ({
            contains: { const: access },
          })),
        },
        security: describeSecurity(SECURITY_VALUES),
        description: DESCRIPTION,
        ...(isText && { max: TEXT_MAX }),
        ...(definition.serviceName === ENVIRONMENTAL_SENSING && {
          measurement: MEASUREMENT,
        }),
      },
    },
  };
}

const CHARACTERISTIC = {
  type: "object",
  if: { required: ["standard"] },
  then: {
    required: ["standard", "access"],
    properties: {
      standard: {
        description: "A characteristic the Bluetooth SIG defines",
        enum: [...STANDARD_CHARACTERISTICS.keys()],
      },
    },
    allOf: [...STANDARD_CHARACTERISTICS].map(describeStandardCharacteristic),
  },
  else: {
    required: ["type", "access"],
    properties: {
      type: {
        description: "How the value travels over the air",
        enum: [...CUSTOM_TYPES.keys()],
      },
    },
    allOf: [...CUSTOM_TYPES].map(describeCustomType),
  },
};

export function createJsonSchema(): JsonSchema {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "Fyrmira device schema",
    description:
      "One line per Bluetooth characteristic; fyrmira-schema compiles it into a C header, Zephyr and NimBLE GATT tables, a TypeScript client and docs",
    type: "object",
    propertyNames: NAME,
    properties: {
      [SERVICE_KEY]: {
        description: "Keeps the service UUID the device already ships with",
        type: "object",
        required: ["uuid"],
        additionalProperties: false,
        properties: { uuid: UUID },
      },
      [SERVICES_KEY]: {
        description:
          "Keeps the UUIDs your other services already ship with, by the name characteristics give in service:",
        type: "object",
        propertyNames: NAME,
        additionalProperties: {
          type: "object",
          required: ["uuid"],
          additionalProperties: false,
          properties: { uuid: UUID },
        },
      },
      [FIRMWARE_UPDATE_KEY]: {
        description: "Adds firmware updates over Bluetooth",
        type: "object",
        required: ["transport", "bootloader"],
        additionalProperties: false,
        properties: {
          transport: { const: SUPPORTED_FIRMWARE_UPDATE.transport },
          bootloader: { const: SUPPORTED_FIRMWARE_UPDATE.bootloader },
        },
      },
    },
    additionalProperties: CHARACTERISTIC,
  };
}
