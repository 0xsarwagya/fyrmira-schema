import { nameValueInUnit, toCamelCase, toPascalCase } from "./names.ts";
import type {
  Access,
  Characteristic,
  DeviceSchema,
  EnumCharacteristic,
  NumberCharacteristic,
  ScaledNumber,
  StructCharacteristic,
  StructField,
} from "./value-types.ts";
import {
  findFieldByteLength,
  findMaxByteLength,
  findRangeInUnit,
  findScaleDivisor,
  findStructByteLength,
  findTypeRangeInUnit,
  isPushed,
  isWritable,
  NUMBER_TYPES,
  SMP_CHARACTERISTIC_UUID,
  SMP_SERVICE_UUID,
} from "./value-types.ts";

type ValueCharacteristic = Exclude<Characteristic, { kind: "command" }>;

// The client's member and the transport's method share one name for each way of writing
const WRITE_METHODS: { access: Access; methodName: string }[] = [
  { access: "write", methodName: "write" },
  { access: "write_without_response", methodName: "writeWithoutResponse" },
];

// biome-ignore-start lint/suspicious/noTemplateCurlyInString: these strings are generated code that uses template literals
const HELPERS = {
  rangeCheck: [
    "function assertInRange(name: string, value: number, minimum: number, maximum: number) {",
    "  if (!(value >= minimum && value <= maximum)) throw new RangeError(`${name} must be from ${minimum} to ${maximum}, got ${value}`)",
    "}",
    "",
    "function encodeBytes(byteLength: number, setValues: (view: DataView) => void) {",
    "  const view = new DataView(new ArrayBuffer(byteLength))",
    "  setValues(view)",
    "  return new Uint8Array(view.buffer)",
    "}",
    "",
  ],
  textWrite: [
    "const textEncoder = new TextEncoder()",
    "",
    "function encodeText(name: string, text: string, maxLength: number) {",
    "  const bytes = textEncoder.encode(text)",
    "  if (bytes.length > maxLength) throw new RangeError(`${name} must be at most ${maxLength} bytes, got ${bytes.length}`)",
    "  return bytes",
    "}",
    "",
  ],
  wholeNumberCheck: [
    "function assertWholeNumber(name: string, value: number) {",
    "  if (!Number.isInteger(value)) throw new RangeError(`${name} must be a whole number, got ${value}`)",
    "}",
    "",
  ],
  byteLengthCheck: [
    "function assertByteLength(name: string, view: DataView, byteLength: number) {",
    "  if (view.byteLength !== byteLength) throw new Error(`${name} needs a ${byteLength}-byte value, got a ${view.byteLength}-byte value`)",
    "}",
    "",
  ],
  textRead: [
    "const textDecoder = new TextDecoder()",
    "",
    "function decodeText(name: string, view: DataView, maxLength: number) {",
    "  if (view.byteLength > maxLength) throw new Error(`${name} must be at most ${maxLength} bytes, got ${view.byteLength}`)",
    "  return textDecoder.decode(view)",
    "}",
    "",
  ],
  enumWrite: [
    "function encodeEnum<Value extends string>(name: string, values: readonly Value[], value: Value) {",
    "  const index = values.indexOf(value)",
    "  if (index < 0) throw new RangeError(`${name} must be one of ${values.join(', ')}, got ${value}`)",
    "  return Uint8Array.of(index)",
    "}",
    "",
  ],
};
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: end of the generated helpers

function listWriteMethods(characteristic: Characteristic) {
  return WRITE_METHODS.filter((method) =>
    characteristic.access.includes(method.access)
  );
}

function formatTypeName(characteristic: Characteristic, deviceName: string) {
  return `${toPascalCase(deviceName)}${toPascalCase(characteristic.key)}`;
}

function formatEnumValuesName(
  characteristic: EnumCharacteristic,
  deviceName: string
) {
  return `${deviceName}_${characteristic.key}_values`.toUpperCase();
}

function formatValueType(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  if (characteristic.kind === "enum" || characteristic.kind === "struct") {
    return formatTypeName(characteristic, deviceName);
  }
  return { number: "number", bool: "boolean", text: "string" }[
    characteristic.kind
  ];
}

function formatEndianness(value: ScaledNumber) {
  return NUMBER_TYPES[value.type].byteLength > 1 ? ", true" : "";
}

function formatRawRead(value: ScaledNumber, offset: number) {
  return `view.get${NUMBER_TYPES[value.type].dataViewType}(${offset}${formatEndianness(value)})`;
}

function formatUnitConversion(value: ScaledNumber, rawValue: string) {
  if (value.scale === 1) {
    return rawValue;
  }
  const divisor = findScaleDivisor(value.scale);
  return divisor ? `${rawValue} / ${divisor}` : `${rawValue} * ${value.scale}`;
}

function formatNumberDecode(value: ScaledNumber, offset: number) {
  return formatUnitConversion(value, formatRawRead(value, offset));
}

function formatScaledValue(value: ScaledNumber, valueInUnit: string) {
  if (value.scale === 1) {
    return valueInUnit;
  }
  const divisor = findScaleDivisor(value.scale);
  return divisor
    ? `${valueInUnit} * ${divisor}`
    : `${valueInUnit} / ${value.scale}`;
}

// A whole-step value is checked, not rounded; a scaled one rounds to its nearest step
function takesWholeNumbers(value: ScaledNumber) {
  return NUMBER_TYPES[value.type].isInteger && value.scale === 1;
}

function formatRawNumber(value: ScaledNumber, valueInUnit: string) {
  if (takesWholeNumbers(value) || !NUMBER_TYPES[value.type].isInteger) {
    return formatScaledValue(value, valueInUnit);
  }
  return `Math.round(${formatScaledValue(value, valueInUnit)})`;
}

function listFieldOffsets(fields: StructField[]) {
  let offset = 0;
  return fields.map((field) => {
    const fieldOffset = offset;
    offset += findFieldByteLength(field);
    return { field, offset: fieldOffset };
  });
}

function formatDecoderName(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  return `decode${formatTypeName(characteristic, deviceName)}`;
}

function formatDecodedType(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  const valueType = formatValueType(characteristic, deviceName);
  const canBeUnknown =
    characteristic.kind === "enum" ||
    (characteristic.kind === "number" &&
      characteristic.unknownRawValue !== undefined);
  return canBeUnknown ? `${valueType} | undefined` : valueType;
}

function listStructDecode(characteristic: StructCharacteristic) {
  const properties = listFieldOffsets(characteristic.fields).map(
    ({ field, offset }) => {
      const decode =
        field.kind === "bool"
          ? `view.getUint8(${offset}) !== 0`
          : formatNumberDecode(field, offset);
      return `    ${toCamelCase(field.name)}: ${decode},`;
    }
  );
  return ["  return {", ...properties, "  }"];
}

function listNumberDecode(characteristic: NumberCharacteristic) {
  if (characteristic.unknownRawValue === undefined) {
    return [`  return ${formatNumberDecode(characteristic, 0)}`];
  }
  return [
    `  const rawValue = ${formatRawRead(characteristic, 0)}`,
    `  return rawValue === ${characteristic.unknownRawValue} ? undefined : ${formatUnitConversion(characteristic, "rawValue")}`,
  ];
}

function listDecode(characteristic: ValueCharacteristic, deviceName: string) {
  if (characteristic.kind === "text") {
    return [
      `  return decodeText('${characteristic.key}', view, ${characteristic.maxLength})`,
    ];
  }
  const lengthCheck = `  assertByteLength('${characteristic.key}', view, ${findMaxByteLength(characteristic)})`;
  if (characteristic.kind === "struct") {
    return [lengthCheck, ...listStructDecode(characteristic)];
  }
  if (characteristic.kind === "number") {
    return [lengthCheck, ...listNumberDecode(characteristic)];
  }
  if (characteristic.kind === "enum") {
    return [
      lengthCheck,
      `  return ${formatEnumValuesName(characteristic, deviceName)}[view.getUint8(0)] as ${formatDecodedType(characteristic, deviceName)}`,
    ];
  }
  return [lengthCheck, "  return view.getUint8(0) !== 0"];
}

function isDecoded(characteristic: Characteristic) {
  return characteristic.access.includes("read") || isPushed(characteristic);
}

function declareDecoder(characteristic: Characteristic, deviceName: string) {
  if (characteristic.kind === "command" || !isDecoded(characteristic)) {
    return [];
  }
  return [
    `function ${formatDecoderName(characteristic, deviceName)}(view: DataView): ${formatDecodedType(characteristic, deviceName)} {`,
    ...listDecode(characteristic, deviceName),
    "}",
    "",
  ];
}

function formatStructEncode(
  characteristic: StructCharacteristic,
  parameterName: string
) {
  const setters = listFieldOffsets(characteristic.fields).map(
    ({ field, offset }) => {
      const fieldValue = `${parameterName}.${toCamelCase(field.name)}`;
      if (field.kind === "bool") {
        return `view.setUint8(${offset}, ${fieldValue} ? 1 : 0)`;
      }
      return `view.set${NUMBER_TYPES[field.type].dataViewType}(${offset}, ${formatRawNumber(field, fieldValue)}${formatEndianness(field)})`;
    }
  );
  return `encodeBytes(${findStructByteLength(characteristic.fields)}, (view) => { ${setters.join("; ")} })`;
}

function formatEncode(
  characteristic: ValueCharacteristic,
  parameterName: string,
  deviceName: string
) {
  if (characteristic.kind === "bool") {
    return `Uint8Array.of(${parameterName} ? 1 : 0)`;
  }
  if (characteristic.kind === "text") {
    return `encodeText('${characteristic.key}', ${parameterName}, ${characteristic.maxLength})`;
  }
  if (characteristic.kind === "enum") {
    return `encodeEnum('${characteristic.key}', ${formatEnumValuesName(characteristic, deviceName)}, ${parameterName})`;
  }
  if (characteristic.kind === "struct") {
    return formatStructEncode(characteristic, parameterName);
  }
  const { byteLength, dataViewType } = NUMBER_TYPES[characteristic.type];
  return `encodeBytes(${byteLength}, (view) => view.set${dataViewType}(0, ${formatRawNumber(characteristic, parameterName)}${formatEndianness(characteristic)}))`;
}

function listNumberChecks(
  name: string,
  value: ScaledNumber,
  valueInUnit: string,
  range: { minimum: number; maximum: number }
) {
  return [
    ...(takesWholeNumbers(value)
      ? [`assertWholeNumber('${name}', ${valueInUnit})`]
      : []),
    `assertInRange('${name}', ${valueInUnit}, ${range.minimum}, ${range.maximum})`,
  ];
}

function listValueChecks(
  characteristic: ValueCharacteristic,
  parameterName: string
) {
  if (characteristic.kind === "number") {
    return listNumberChecks(
      characteristic.key,
      characteristic,
      parameterName,
      findRangeInUnit(characteristic)
    );
  }
  if (characteristic.kind !== "struct") {
    return [];
  }
  return characteristic.fields.flatMap((field) =>
    field.kind === "bool"
      ? []
      : listNumberChecks(
          `${characteristic.key}.${field.name}`,
          field,
          `${parameterName}.${toCamelCase(field.name)}`,
          findTypeRangeInUnit(field)
        )
  );
}

function formatWrite(
  characteristic: ValueCharacteristic,
  methodName: string,
  parameter: string,
  parameterName: string,
  deviceName: string
) {
  const write = `transport.${methodName}(uuids.${toCamelCase(characteristic.key)}, ${formatEncode(characteristic, parameterName, deviceName)})`;
  const valueChecks = listValueChecks(characteristic, parameterName);
  if (valueChecks.length === 0) {
    return [`      ${methodName}: (${parameter}) => ${write},`];
  }
  return [
    `      ${methodName}: (${parameter}) => {`,
    ...valueChecks.map((check) => `        ${check}`),
    `        return ${write}`,
    "      },",
  ];
}

function formatMember(characteristic: Characteristic, deviceName: string) {
  const clientName = toCamelCase(characteristic.key);
  if (characteristic.kind === "command") {
    const [method] = listWriteMethods(characteristic);
    return [
      `    ${clientName}: () => transport.${method.methodName}(uuids.${clientName}, Uint8Array.of(1)),`,
    ];
  }
  const parameterName = toCamelCase(nameValueInUnit(characteristic));
  const valueType = formatValueType(characteristic, deviceName);
  const decoderName = formatDecoderName(characteristic, deviceName);
  return [
    `    ${clientName}: {`,
    ...(characteristic.access.includes("read")
      ? [
          `      read: () => transport.read(uuids.${clientName}).then(${decoderName}),`,
        ]
      : []),
    ...(isPushed(characteristic)
      ? [
          `      subscribe: (listener: (${parameterName}: ${formatDecodedType(characteristic, deviceName)}) => void) => transport.subscribe(uuids.${clientName}, (view) => listener(${decoderName}(view))),`,
        ]
      : []),
    ...listWriteMethods(characteristic).flatMap((method) =>
      formatWrite(
        characteristic,
        method.methodName,
        `${parameterName}: ${valueType}`,
        parameterName,
        deviceName
      )
    ),
    "    },",
  ];
}

function declareValueType(characteristic: Characteristic, deviceName: string) {
  const typeName = formatTypeName(characteristic, deviceName);
  if (characteristic.kind === "enum") {
    const valuesName = formatEnumValuesName(characteristic, deviceName);
    return [
      `export const ${valuesName} = [${characteristic.values.map((value) => `'${value}'`).join(", ")}] as const`,
      "",
      `export type ${typeName} = (typeof ${valuesName})[number]`,
      "",
    ];
  }
  if (characteristic.kind !== "struct") {
    return [];
  }
  const properties = characteristic.fields.map(
    (field) =>
      `${toCamelCase(field.name)}: ${field.kind === "bool" ? "boolean" : "number"}`
  );
  return [`export type ${typeName} = { ${properties.join("; ")} }`, ""];
}

function isWrittenInWholeNumbers(characteristic: Characteristic) {
  if (!isWritable(characteristic)) {
    return false;
  }
  if (characteristic.kind === "number") {
    return takesWholeNumbers(characteristic);
  }
  return (
    characteristic.kind === "struct" &&
    characteristic.fields.some(
      (field) => field.kind === "number" && takesWholeNumbers(field)
    )
  );
}

function selectHelpers(characteristics: Characteristic[]) {
  const isWritten = (kinds: Characteristic["kind"][]) =>
    characteristics.some(
      (characteristic) =>
        kinds.includes(characteristic.kind) && isWritable(characteristic)
    );
  const isDecodedAs = (isText: boolean) =>
    characteristics.some(
      (characteristic) =>
        characteristic.kind !== "command" &&
        isDecoded(characteristic) &&
        (characteristic.kind === "text") === isText
    );
  return [
    ...(isWritten(["number", "struct"]) ? HELPERS.rangeCheck : []),
    ...(characteristics.some(isWrittenInWholeNumbers)
      ? HELPERS.wholeNumberCheck
      : []),
    ...(isWritten(["text"]) ? HELPERS.textWrite : []),
    ...(isDecodedAs(false) ? HELPERS.byteLengthCheck : []),
    ...(isDecodedAs(true) ? HELPERS.textRead : []),
    ...(isWritten(["enum"]) ? HELPERS.enumWrite : []),
  ];
}

function declareTransport(characteristics: Characteristic[], typeName: string) {
  const hasWriteWithoutResponse = characteristics.some((characteristic) =>
    characteristic.access.includes("write_without_response")
  );
  return [
    `export interface ${typeName}Transport {`,
    "  read(characteristicUuid: string): Promise<DataView>",
    "  write(characteristicUuid: string, value: Uint8Array): Promise<void>",
    ...(hasWriteWithoutResponse
      ? [
          "  writeWithoutResponse(characteristicUuid: string, value: Uint8Array): Promise<void>",
        ]
      : []),
    "  subscribe(characteristicUuid: string, listener: (value: DataView) => void): Promise<() => void>",
    "}",
    "",
  ];
}

export function generateTypeScriptClient(
  schema: DeviceSchema,
  schemaFileName: string
) {
  const { deviceName, services, characteristics, firmwareUpdate } = schema;
  const typeName = toPascalCase(deviceName);
  const constantPrefix = deviceName.toUpperCase();
  const firmwareUpdateLines = firmwareUpdate
    ? [
        `export const ${constantPrefix}_FIRMWARE_UPDATE = {`,
        "  transport: 'mcumgr',",
        "  bootloader: 'mcuboot',",
        `  serviceUuid: '${SMP_SERVICE_UUID}',`,
        `  characteristicUuid: '${SMP_CHARACTERISTIC_UUID}',`,
        "} as const",
        "",
      ]
    : [];
  return [
    `// Generated by the Fyrmira schema compiler from ${schemaFileName}. Change the schema and regenerate; don't edit this file.`,
    "",
    ...declareTransport(characteristics, typeName),
    `export const ${constantPrefix}_SERVICE_UUIDS = {`,
    ...services.map(
      (service) => `  ${toCamelCase(service.name)}: '${service.uuid}',`
    ),
    "} as const",
    "",
    `export const ${constantPrefix}_CHARACTERISTIC_UUIDS = {`,
    ...characteristics.map(
      (characteristic) =>
        `  ${toCamelCase(characteristic.key)}: '${characteristic.uuid}',`
    ),
    "} as const",
    "",
    ...firmwareUpdateLines,
    ...characteristics.flatMap((characteristic) => [
      ...declareValueType(characteristic, deviceName),
      ...declareDecoder(characteristic, deviceName),
    ]),
    ...selectHelpers(characteristics),
    `export function create${typeName}(transport: ${typeName}Transport) {`,
    `  const uuids = ${constantPrefix}_CHARACTERISTIC_UUIDS`,
    "  return {",
    ...characteristics.flatMap((characteristic) =>
      formatMember(characteristic, deviceName)
    ),
    "  }",
    "}",
    "",
    `export type ${typeName} = ReturnType<typeof create${typeName}>`,
    "",
  ].join("\n");
}
