import type { ValueCharacteristic } from "./c-values.ts";
import { nameValueInUnit, toCamelCase, toPascalCase } from "./names.ts";
import type {
  Access,
  Characteristic,
  DeviceSchema,
  EnumCharacteristic,
  FlagsCharacteristic,
  ItemListCharacteristic,
  LimitedNumber,
  NumberCharacteristic,
  ScaledNumber,
  StructCharacteristic,
  StructField,
} from "./value-types.ts";
import {
  findFieldByteLength,
  findFlagsType,
  findHeaderByteLength,
  findInstances,
  findItemByteLength,
  findMaxByteLength,
  findPrefixByteLength,
  findRangeInUnit,
  findScaleDivisor,
  findStructByteLength,
  isPushed,
  isWritable,
  NUMBER_TYPES,
  SERIES_SEQUENCE_TYPE,
  SMP_CHARACTERISTIC_UUID,
  SMP_SERVICE_UUID,
} from "./value-types.ts";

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
  ],
  encodeBytes: [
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
  itemCountText: [
    "function formatItemCount(minLength: number, maxLength: number) {",
    "  return minLength === maxLength ? `${minLength}` : `${minLength} to ${maxLength}`",
    "}",
    "",
  ],
  itemCountCheck: [
    "function assertItemCount(name: string, count: number, minLength: number, maxLength: number) {",
    "  if (count < minLength || count > maxLength) throw new RangeError(`${name} needs ${formatItemCount(minLength, maxLength)} values, got ${count}`)",
    "}",
    "",
  ],
  medicalFloat: [
    "function decodeMedicalFloat(view: DataView, offset: number) {",
    "  const bits = view.getUint32(offset, true)",
    "  const mantissa = (bits << 8) >> 8",
    "  const exponent = bits >> 24",
    "  if (mantissa >= 0x7ffffe || mantissa <= -0x7ffffe) return undefined",
    "  return exponent < 0 ? mantissa / 10 ** -exponent : mantissa * 10 ** exponent",
    "}",
    "",
  ],
  itemCount: [
    "function countItems(name: string, view: DataView, headerByteLength: number, itemByteLength: number, minLength: number, maxLength: number) {",
    "  const count = (view.byteLength - headerByteLength) / itemByteLength",
    "  if (!Number.isInteger(count) || count < minLength || count > maxLength) throw new Error(`${name} needs ${formatItemCount(minLength, maxLength)} values of ${itemByteLength} bytes, got ${view.byteLength} bytes`)",
    "  return count",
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

const PLAIN_VALUE_TYPES: Partial<Record<Characteristic["kind"], string>> = {
  number: "number",
  bool: "boolean",
  text: "string",
  array: "number[]",
};

function formatValueType(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  return (
    PLAIN_VALUE_TYPES[characteristic.kind] ??
    formatTypeName(characteristic, deviceName)
  );
}

function formatParameterType(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  const valueType = formatValueType(characteristic, deviceName);
  return characteristic.kind === "array" ? `readonly ${valueType}` : valueType;
}

function formatEndianness(value: ScaledNumber) {
  return NUMBER_TYPES[value.type].byteLength > 1 ? ", true" : "";
}

function formatRawRead(value: ScaledNumber, offset: number | string) {
  return `view.get${NUMBER_TYPES[value.type].dataViewType}(${offset}${formatEndianness(value)})`;
}

function formatUnitConversion(value: ScaledNumber, rawValue: string) {
  if (value.scale === 1) {
    return rawValue;
  }
  const divisor = findScaleDivisor(value.scale);
  return divisor ? `${rawValue} / ${divisor}` : `${rawValue} * ${value.scale}`;
}

function formatNumberDecode(value: ScaledNumber, offset: number | string) {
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
      (characteristic.unknownRawValue !== undefined ||
        characteristic.isMedicalFloat));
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
  const offset = findPrefixByteLength(characteristic);
  if (characteristic.isMedicalFloat) {
    return [`  return decodeMedicalFloat(view, ${offset})`];
  }
  if (characteristic.unknownRawValue === undefined) {
    return [`  return ${formatNumberDecode(characteristic, offset)}`];
  }
  return [
    `  const rawValue = ${formatRawRead(characteristic, offset)}`,
    `  return rawValue === ${characteristic.unknownRawValue} ? undefined : ${formatUnitConversion(characteristic, "rawValue")}`,
  ];
}

// The flags say whether the value follows as one byte or in its full type
function listNarrowFormDecode(
  characteristic: NumberCharacteristic,
  wideFormatFlag: number
) {
  const offset = findPrefixByteLength(characteristic);
  return [
    `  const isWideFormat = view.byteLength > 0 && (view.getUint8(0) & ${wideFormatFlag}) !== 0`,
    `  assertByteLength('${characteristic.key}', view, isWideFormat ? ${findMaxByteLength(characteristic)} : ${offset + 1})`,
    `  return isWideFormat ? ${formatNumberDecode(characteristic, offset)} : ${formatUnitConversion(characteristic, `view.getUint8(${offset})`)}`,
  ];
}

function formatFlagValue(bitIndex: number) {
  return `0x${(2 ** bitIndex).toString(16)}`;
}

function listFlagsDecode(characteristic: FlagsCharacteristic) {
  const type = findFlagsType(characteristic.bits.length);
  const properties = characteristic.bits.map(
    (bit, index) =>
      `    ${toCamelCase(bit)}: (bits & ${formatFlagValue(index)}) !== 0,`
  );
  return [
    `  const bits = ${formatRawRead({ type, scale: 1 }, 0)}`,
    "  return {",
    ...properties,
    "  }",
  ];
}

function formatItemOffset(characteristic: ItemListCharacteristic) {
  const itemByteLength = findItemByteLength(characteristic);
  const headerByteLength = findHeaderByteLength(characteristic);
  const itemOffset =
    itemByteLength === 1 ? "index" : `index * ${itemByteLength}`;
  return headerByteLength === 0
    ? itemOffset
    : `${headerByteLength} + ${itemOffset}`;
}

function listItemListDecode(characteristic: ItemListCharacteristic) {
  const minLength =
    characteristic.kind === "array" ? characteristic.minLength : 0;
  const count = `countItems('${characteristic.key}', view, ${findHeaderByteLength(characteristic)}, ${findItemByteLength(characteristic)}, ${minLength}, ${characteristic.maxLength})`;
  const items = `Array.from({ length: ${count} }, (_, index) => ${formatNumberDecode(characteristic, formatItemOffset(characteristic))})`;
  if (characteristic.kind === "array") {
    return [`  return ${items}`];
  }
  return [
    "  return {",
    `    sequence: ${formatRawRead({ type: SERIES_SEQUENCE_TYPE, scale: 1 }, 0)},`,
    `    samples: ${items},`,
    "  }",
  ];
}

function listDecode(characteristic: ValueCharacteristic, deviceName: string) {
  if (characteristic.kind === "text") {
    return [
      `  return decodeText('${characteristic.key}', view, ${characteristic.maxLength})`,
    ];
  }
  if (characteristic.kind === "array" || characteristic.kind === "series") {
    return listItemListDecode(characteristic);
  }
  const lengthCheck = `  assertByteLength('${characteristic.key}', view, ${findMaxByteLength(characteristic)})`;
  if (characteristic.kind === "struct") {
    return [lengthCheck, ...listStructDecode(characteristic)];
  }
  if (
    characteristic.kind === "number" &&
    characteristic.wideFormatFlag !== undefined
  ) {
    return listNarrowFormDecode(characteristic, characteristic.wideFormatFlag);
  }
  if (characteristic.kind === "number") {
    return [lengthCheck, ...listNumberDecode(characteristic)];
  }
  if (characteristic.kind === "enum") {
    return [
      lengthCheck,
      `  return ${formatEnumValuesName(characteristic, deviceName)}[view.getUint8(0)${characteristic.firstCode ? ` - ${characteristic.firstCode}` : ""}] as ${formatDecodedType(characteristic, deviceName)}`,
    ];
  }
  if (characteristic.kind === "flags") {
    return [lengthCheck, ...listFlagsDecode(characteristic)];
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

function formatFlagsEncode(
  characteristic: FlagsCharacteristic,
  parameterName: string
) {
  const type = findFlagsType(characteristic.bits.length);
  const { byteLength, dataViewType } = NUMBER_TYPES[type];
  const bits = characteristic.bits
    .map(
      (bit, index) =>
        `(${parameterName}.${toCamelCase(bit)} ? ${formatFlagValue(index)} : 0)`
    )
    .join(" + ");
  return `encodeBytes(${byteLength}, (view) => view.set${dataViewType}(0, ${bits}${formatEndianness({ type, scale: 1 })}))`;
}

function formatArrayEncode(
  characteristic: ItemListCharacteristic,
  parameterName: string
) {
  const { byteLength, dataViewType } = NUMBER_TYPES[characteristic.type];
  return `encodeBytes(${parameterName}.length * ${byteLength}, (view) => ${parameterName}.forEach((item, index) => view.set${dataViewType}(${formatItemOffset(characteristic)}, ${formatRawNumber(characteristic, "item")}${formatEndianness(characteristic)})))`;
}

function formatEncode(
  characteristic: ValueCharacteristic,
  parameterName: string,
  deviceName: string
) {
  if (characteristic.kind === "flags") {
    return formatFlagsEncode(characteristic, parameterName);
  }
  if (characteristic.kind === "array" || characteristic.kind === "series") {
    return formatArrayEncode(characteristic, parameterName);
  }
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
  value: LimitedNumber,
  valueInUnit: string
) {
  const range = findRangeInUnit(value);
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
    return listNumberChecks(characteristic.key, characteristic, parameterName);
  }
  if (characteristic.kind === "array") {
    return [
      `assertItemCount('${characteristic.key}', ${parameterName}.length, ${characteristic.minLength}, ${characteristic.maxLength})`,
      `for (const item of ${parameterName}) {`,
      ...listNumberChecks(
        `${characteristic.key}[]`,
        characteristic,
        "item"
      ).map((check) => `  ${check}`),
      "}",
    ];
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
          `${parameterName}.${toCamelCase(field.name)}`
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
  const write = `transport.${methodName}(characteristics.${toCamelCase(characteristic.key)}, ${formatEncode(characteristic, parameterName, deviceName)})`;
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

function nameParameter(characteristic: ValueCharacteristic) {
  const isList =
    characteristic.kind === "array" || characteristic.kind === "series";
  return toCamelCase(
    isList ? characteristic.key : nameValueInUnit(characteristic)
  );
}

// A description in a doc comment never ends the comment early
function formatDocComment(characteristic: Characteristic) {
  return characteristic.description
    ? [`    /** ${characteristic.description.replaceAll("*/", "* /")} */`]
    : [];
}

function formatMember(characteristic: Characteristic, deviceName: string) {
  const clientName = toCamelCase(characteristic.key);
  if (characteristic.kind === "command") {
    const [method] = listWriteMethods(characteristic);
    const address = `characteristics.${clientName}`;
    const command = characteristic.isConfirmed
      ? `transport.read(${address}).then((challenge) => transport.${method.methodName}(${address}, new Uint8Array(challenge.buffer, challenge.byteOffset, challenge.byteLength)))`
      : `transport.${method.methodName}(${address}, Uint8Array.of(1))`;
    return [
      ...formatDocComment(characteristic),
      `    ${clientName}: () => ${command},`,
    ];
  }
  const parameterName = nameParameter(characteristic);
  const parameterType = formatParameterType(characteristic, deviceName);
  const decoderName = formatDecoderName(characteristic, deviceName);
  return [
    ...formatDocComment(characteristic),
    `    ${clientName}: {`,
    ...(characteristic.access.includes("read")
      ? [
          `      read: () => transport.read(characteristics.${clientName}).then(${decoderName}),`,
        ]
      : []),
    ...(isPushed(characteristic)
      ? [
          `      subscribe: (listener: (${parameterName}: ${formatDecodedType(characteristic, deviceName)}) => void) => transport.subscribe(characteristics.${clientName}, (view) => listener(${decoderName}(view))),`,
        ]
      : []),
    ...listWriteMethods(characteristic).flatMap((method) =>
      formatWrite(
        characteristic,
        method.methodName,
        `${parameterName}: ${parameterType}`,
        parameterName,
        deviceName
      )
    ),
    "    },",
  ];
}

function declareValueType(characteristic: Characteristic, deviceName: string) {
  const typeName = formatTypeName(characteristic, deviceName);
  if (characteristic.kind === "flags") {
    const properties = characteristic.bits.map(
      (bit) => `${toCamelCase(bit)}: boolean`
    );
    return [`export type ${typeName} = { ${properties.join("; ")} }`, ""];
  }
  if (characteristic.kind === "series") {
    return [
      `export const ${`${deviceName}_${characteristic.key}_interval_ms`.toUpperCase()} = ${characteristic.interval}`,
      "",
      "/** sequence: how many samples the device sent before samples[0] */",
      `export type ${typeName} = { sequence: number; samples: number[] }`,
      "",
    ];
  }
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
  if (characteristic.kind === "number" || characteristic.kind === "array") {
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
  const isDecodedAs = (kinds: Characteristic["kind"][]) =>
    characteristics.some(
      (characteristic) =>
        isDecoded(characteristic) && kinds.includes(characteristic.kind)
    );
  return [
    ...(isWritten(["number", "struct", "array"]) ? HELPERS.rangeCheck : []),
    ...(isWritten(["number", "struct", "array", "flags"])
      ? HELPERS.encodeBytes
      : []),
    ...(characteristics.some(isWrittenInWholeNumbers)
      ? HELPERS.wholeNumberCheck
      : []),
    ...(isWritten(["array"]) || isDecodedAs(["array", "series"])
      ? HELPERS.itemCountText
      : []),
    ...(isWritten(["array"]) ? HELPERS.itemCountCheck : []),
    ...(isWritten(["text"]) ? HELPERS.textWrite : []),
    ...(isDecodedAs(["number", "bool", "enum", "struct", "flags"])
      ? HELPERS.byteLengthCheck
      : []),
    ...(isDecodedAs(["array", "series"]) ? HELPERS.itemCount : []),
    ...(characteristics.some(
      (characteristic) =>
        characteristic.kind === "number" && characteristic.isMedicalFloat
    )
      ? HELPERS.medicalFloat
      : []),
    ...(isDecodedAs(["text"]) ? HELPERS.textRead : []),
    ...(isWritten(["enum"]) ? HELPERS.enumWrite : []),
  ];
}

// Web Bluetooth and the native BLE libraries find a characteristic through its service
function declareTransport(characteristics: Characteristic[], typeName: string) {
  const hasWriteWithoutResponse = characteristics.some((characteristic) =>
    characteristic.access.includes("write_without_response")
  );
  const address = `${typeName}CharacteristicAddress`;
  return [
    `export interface ${address} {`,
    "  serviceUuid: string",
    "  characteristicUuid: string",
    "  /** Which characteristic with this UUID in the service, counting from 0 in the order the device lists them */",
    "  instance: number",
    "}",
    "",
    `export interface ${typeName}Transport {`,
    `  read(characteristic: ${address}): Promise<DataView>`,
    `  write(characteristic: ${address}, value: Uint8Array): Promise<void>`,
    ...(hasWriteWithoutResponse
      ? [
          `  writeWithoutResponse(characteristic: ${address}, value: Uint8Array): Promise<void>`,
        ]
      : []),
    `  subscribe(characteristic: ${address}, listener: (value: DataView) => void): Promise<() => void>`,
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
  const serviceUuids = new Map(
    services.map((service) => [service.name, service.uuid])
  );
  const instances = findInstances(characteristics);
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
    `export const ${constantPrefix}_CHARACTERISTICS = {`,
    ...characteristics.map(
      (characteristic) =>
        `  ${toCamelCase(characteristic.key)}: { serviceUuid: '${serviceUuids.get(characteristic.serviceName)}', characteristicUuid: '${characteristic.uuid}', instance: ${instances.get(characteristic.key)} },`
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
    `  const characteristics = ${constantPrefix}_CHARACTERISTICS`,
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
