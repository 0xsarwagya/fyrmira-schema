import type { ValueCharacteristic } from "./c-values.ts";
import {
  describeCValue,
  formatGet,
  formatHexByte,
  formatMacroPrefix,
  formatPut,
  formatTypeName,
  listRawLimitChecks,
  nameCValue,
} from "./c-values.ts";
import { findDecimalExponent } from "./descriptors.ts";
import { nameStructMember } from "./names.ts";
import type {
  Characteristic,
  EnumCharacteristic,
  FlagsCharacteristic,
  ItemListCharacteristic,
  NumberCharacteristic,
  NumberTypeName,
  StructCharacteristic,
  StructField,
  TextCharacteristic,
} from "./value-types.ts";
import {
  findFieldByteLength,
  findFlagsType,
  findHeaderByteLength,
  findItemByteLength,
  findMaxByteLength,
  findPrefixByteLength,
  hasFixedByteLength,
  isPushed,
  isWritable,
  NUMBER_TYPES,
  SERIES_SEQUENCE_TYPE,
} from "./value-types.ts";

interface CodecContext {
  devicePrefix: string;
  macroPrefix: string;
  valueName: string;
}

const WRONG_LENGTH = "\t\treturn -EMSGSIZE;";
const NOT_ALLOWED = "\t\treturn -EINVAL;";

export function isEncoded(characteristic: Characteristic) {
  return characteristic.access.includes("read") || isPushed(characteristic);
}

export function isDecoded(characteristic: Characteristic) {
  return characteristic.kind !== "command" && isWritable(characteristic);
}

function returnWhen(condition: string, statement: string) {
  return [`\tif (${condition}) {`, statement, "\t}"];
}

function returnWhenAny(conditions: string[], statement: string) {
  return conditions.length === 0
    ? []
    : returnWhen(conditions.join(" || "), statement);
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

function formatItemsByteLength(
  characteristic: ItemListCharacteristic,
  count: string
) {
  const itemByteLength = findItemByteLength(characteristic);
  const itemsByteLength =
    itemByteLength === 1 ? count : `${count} * ${itemByteLength}`;
  const headerByteLength = findHeaderByteLength(characteristic);
  return headerByteLength === 0
    ? itemsByteLength
    : `${headerByteLength} + ${itemsByteLength}`;
}

function listCountChecks(
  characteristic: ItemListCharacteristic,
  count: string,
  context: CodecContext
) {
  const minLength =
    characteristic.kind === "array" ? characteristic.minLength : 0;
  return [
    `${count} > ${context.macroPrefix}_MAX_LENGTH`,
    ...(minLength > 0 ? [`${count} < ${context.macroPrefix}_MIN_LENGTH`] : []),
  ];
}

function listItemListEncode(
  characteristic: ItemListCharacteristic,
  context: CodecContext
) {
  const { devicePrefix, macroPrefix, valueName } = context;
  const isFixed = hasFixedByteLength(characteristic);
  const count = isFixed ? `${macroPrefix}_LENGTH` : "count";
  const header =
    characteristic.kind === "series"
      ? [`\t${formatPut(SERIES_SEQUENCE_TYPE, "0", "sequence", devicePrefix)}`]
      : [];
  const itemChecks = returnWhenAny(
    listRawLimitChecks(characteristic, `${valueName}[index]`, macroPrefix),
    NOT_ALLOWED
  ).map((line) => `\t${line}`);
  return [
    ...(isFixed
      ? []
      : returnWhenAny(
          listCountChecks(characteristic, "count", context),
          WRONG_LENGTH
        )),
    ...header,
    `\tfor (size_t index = 0; index < ${count}; index++) {`,
    ...itemChecks,
    `\t\t${formatPut(characteristic.type, formatItemOffset(characteristic), `${valueName}[index]`, devicePrefix)}`,
    "\t}",
    isFixed
      ? `\treturn ${findMaxByteLength(characteristic)};`
      : `\treturn (int)(${formatItemsByteLength(characteristic, "count")});`,
  ];
}

function listTextEncode(context: CodecContext) {
  const { macroPrefix, valueName } = context;
  return [
    "\tsize_t length = 0;",
    `\twhile (length < ${macroPrefix}_MAX_LENGTH && ${valueName}[length] != '\\0') {`,
    "\t\tlength++;",
    "\t}",
    ...returnWhen(`${valueName}[length] != '\\0'`, WRONG_LENGTH),
    `\tmemcpy(bytes, ${valueName}, length);`,
    "\treturn (int)length;",
  ];
}

function listStructEncode(
  characteristic: StructCharacteristic,
  context: CodecContext
) {
  let offset = 0;
  const formatMember = (field: StructField) =>
    `${context.valueName}->${nameStructMember(field.name)}`;
  const fieldChecks = characteristic.fields.flatMap((field) =>
    field.kind === "number"
      ? listRawLimitChecks(
          field,
          formatMember(field),
          `${context.macroPrefix}_${field.name.toUpperCase()}`
        )
      : []
  );
  const puts = characteristic.fields.map((field) => {
    const fieldOffset = offset;
    offset += findFieldByteLength(field);
    const member = formatMember(field);
    return field.kind === "bool"
      ? `\tbytes[${fieldOffset}] = ${member} ? 1 : 0;`
      : `\t${formatPut(field.type, String(fieldOffset), member, context.devicePrefix)}`;
  });
  return [
    ...returnWhenAny(fieldChecks, NOT_ALLOWED),
    ...puts,
    `\treturn ${offset};`,
  ];
}

// A medfloat32 is the scale's exponent in the top byte over a 24-bit mantissa, the raw value
function formatMedicalFloat(
  characteristic: NumberCharacteristic,
  valueName: string
) {
  const BYTE_MASK = 0xff;
  const EXPONENT_SHIFT = 24;
  const exponent = findDecimalExponent(characteristic.scale) ?? 0;
  // biome-ignore lint/suspicious/noBitwiseOperators: the exponent travels as the top two's-complement byte
  const exponentBits = ((exponent & BYTE_MASK) << EXPONENT_SHIFT) >>> 0;
  return `0x${exponentBits.toString(16).toUpperCase().padStart(8, "0")}U | ((uint32_t)${valueName} & 0x00FFFFFFU)`;
}

// The narrow form leaves out the flag and sends one byte; the SIG asks for it whenever the value fits
function listNarrowFormEncode(
  characteristic: NumberCharacteristic,
  wideFormatFlag: number,
  context: CodecContext
) {
  const { devicePrefix, valueName } = context;
  const flags = characteristic.prefix?.[0] ?? 0;
  const narrowLength = findPrefixByteLength(characteristic) + 1;
  // biome-ignore lint/suspicious/noBitwiseOperators: the flag is one bit of the flags byte
  const wideFlags = flags | wideFormatFlag;
  return [
    `\tif (${valueName} <= UINT8_MAX) {`,
    `\t\tbytes[0] = ${formatHexByte(flags)};`,
    `\t\tbytes[1] = (uint8_t)${valueName};`,
    `\t\treturn ${narrowLength};`,
    "\t}",
    `\tbytes[0] = ${formatHexByte(wideFlags)};`,
    `\t${formatPut(characteristic.type, "1", valueName, devicePrefix)}`,
    `\treturn ${findMaxByteLength(characteristic)};`,
  ];
}

function listNumberEncode(
  characteristic: NumberCharacteristic,
  context: CodecContext
) {
  if (characteristic.wideFormatFlag !== undefined) {
    return [
      ...returnWhenAny(
        listRawLimitChecks(
          characteristic,
          context.valueName,
          context.macroPrefix
        ),
        NOT_ALLOWED
      ),
      ...listNarrowFormEncode(
        characteristic,
        characteristic.wideFormatFlag,
        context
      ),
    ];
  }
  const { devicePrefix, macroPrefix, valueName } = context;
  const prefix = characteristic.prefix ?? [];
  const offset = String(findPrefixByteLength(characteristic));
  const put = characteristic.isMedicalFloat
    ? `${devicePrefix}_put_le32(&bytes[${offset}], ${formatMedicalFloat(characteristic, valueName)});`
    : formatPut(characteristic.type, offset, valueName, devicePrefix);
  return [
    ...returnWhenAny(
      listRawLimitChecks(characteristic, valueName, macroPrefix),
      NOT_ALLOWED
    ),
    ...prefix.map((byte, index) => `\tbytes[${index}] = ${byte};`),
    `\t${put}`,
    `\treturn ${findMaxByteLength(characteristic)};`,
  ];
}

function listEncode(
  characteristic: ValueCharacteristic,
  context: CodecContext
): string[] {
  const { devicePrefix, valueName } = context;
  const byteLength = findMaxByteLength(characteristic);
  switch (characteristic.kind) {
    case "bool":
      return [`\tbytes[0] = ${valueName} ? 1 : 0;`, "\treturn 1;"];
    case "enum":
      return [
        ...returnWhenAny(
          listEnumChecks(characteristic, `(unsigned int)${valueName}`, context),
          NOT_ALLOWED
        ),
        `\tbytes[0] = (uint8_t)${valueName};`,
        "\treturn 1;",
      ];
    case "text":
      return listTextEncode(context);
    case "struct":
      return listStructEncode(characteristic, context);
    case "array":
    case "series":
      return listItemListEncode(characteristic, context);
    case "flags":
      return [
        ...returnWhenAny(
          listFlagsChecks(characteristic, valueName, context),
          NOT_ALLOWED
        ),
        `\t${formatPut(findFlagsType(characteristic.bits.length), "0", valueName, devicePrefix)}`,
        `\treturn ${byteLength};`,
      ];
    default:
      return listNumberEncode(characteristic, context);
  }
}

function listReceivedNumber(
  type: NumberTypeName,
  offset: string,
  limitChecks: string[],
  devicePrefix: string
) {
  return [
    `\tconst ${NUMBER_TYPES[type].cType} received = ${formatGet(type, offset, devicePrefix)};`,
    ...returnWhenAny(limitChecks, NOT_ALLOWED),
  ];
}

function listTextDecode(context: CodecContext) {
  const { macroPrefix, valueName } = context;
  return [
    ...returnWhen(`length > ${macroPrefix}_MAX_LENGTH`, WRONG_LENGTH),
    ...returnWhen("memchr(bytes, '\\0', length) != NULL", NOT_ALLOWED),
    `\tmemcpy(${valueName}, bytes, length);`,
    `\t${valueName}[length] = '\\0';`,
    "\treturn 0;",
  ];
}

function listStructDecode(
  characteristic: StructCharacteristic,
  context: CodecContext
) {
  const { devicePrefix, macroPrefix, valueName } = context;
  let offset = 0;
  const fieldLines = characteristic.fields.flatMap((field) => {
    const fieldOffset = offset;
    offset += findFieldByteLength(field);
    const member = `received.${nameStructMember(field.name)}`;
    if (field.kind === "bool") {
      return [
        ...returnWhen(`bytes[${fieldOffset}] > 1`, NOT_ALLOWED),
        `\t${member} = bytes[${fieldOffset}] == 1;`,
      ];
    }
    const fieldMacroPrefix = `${macroPrefix}_${field.name.toUpperCase()}`;
    return [
      `\t${member} = ${formatGet(field.type, String(fieldOffset), devicePrefix)};`,
      ...returnWhenAny(
        listRawLimitChecks(field, member, fieldMacroPrefix),
        NOT_ALLOWED
      ),
    ];
  });
  return [
    ...returnWhen(`length != ${offset}`, WRONG_LENGTH),
    `\tstruct ${formatTypeName(characteristic.key, devicePrefix)} received;`,
    ...fieldLines,
    `\t*${valueName} = received;`,
    "\treturn 0;",
  ];
}

function listItemListDecode(
  characteristic: ItemListCharacteristic,
  context: CodecContext
) {
  const { devicePrefix, macroPrefix, valueName } = context;
  const itemByteLength = findItemByteLength(characteristic);
  const isFixed = hasFixedByteLength(characteristic);
  const count = isFixed ? `${macroPrefix}_LENGTH` : "received_count";
  const lengthChecks = isFixed
    ? [`length != ${findMaxByteLength(characteristic)}`]
    : [
        ...(itemByteLength === 1 ? [] : [`length % ${itemByteLength} != 0`]),
        ...listCountChecks(
          characteristic,
          formatItemsCount(itemByteLength),
          context
        ),
      ];
  const itemLines = listReceivedNumber(
    characteristic.type,
    formatItemOffset(characteristic),
    listRawLimitChecks(characteristic, "received", macroPrefix),
    devicePrefix
  ).map((line) => `\t${line}`);
  return [
    ...returnWhenAny(lengthChecks, WRONG_LENGTH),
    ...(isFixed
      ? []
      : [
          `\tconst size_t received_count = ${formatItemsCount(itemByteLength)};`,
        ]),
    `\tfor (size_t index = 0; index < ${count}; index++) {`,
    ...itemLines,
    `\t\t${valueName}[index] = received;`,
    "\t}",
    ...(isFixed ? [] : ["\t*count = received_count;"]),
    "\treturn 0;",
  ];
}

function formatItemsCount(itemByteLength: number) {
  return itemByteLength === 1 ? "length" : `length / ${itemByteLength}`;
}

// A bit without a name never travels
function listFlagsChecks(
  characteristic: FlagsCharacteristic,
  valueExpression: string,
  context: CodecContext
) {
  const type = findFlagsType(characteristic.bits.length);
  const isEveryBitUsed =
    characteristic.bits.length === NUMBER_TYPES[type].byteLength * 8;
  return isEveryBitUsed
    ? []
    : [`(${valueExpression} & ~${context.macroPrefix}_ALL) != 0`];
}

function listEnumChecks(
  characteristic: EnumCharacteristic,
  valueExpression: string,
  context: CodecContext
) {
  const formatValueMacro = (value: string | undefined) =>
    formatMacroPrefix(`${characteristic.key}_${value}`, context.devicePrefix);
  return [
    ...(characteristic.firstCode
      ? [`${valueExpression} < ${formatValueMacro(characteristic.values[0])}`]
      : []),
    `${valueExpression} > ${formatValueMacro(characteristic.values.at(-1))}`,
  ];
}

function listFlagsDecode(
  characteristic: FlagsCharacteristic,
  context: CodecContext
) {
  const type = findFlagsType(characteristic.bits.length);
  return [
    ...returnWhen(`length != ${NUMBER_TYPES[type].byteLength}`, WRONG_LENGTH),
    ...listReceivedNumber(
      type,
      "0",
      listFlagsChecks(characteristic, "received", context),
      context.devicePrefix
    ),
    `\t*${context.valueName} = received;`,
    "\treturn 0;",
  ];
}

function listDecode(
  characteristic: ValueCharacteristic,
  context: CodecContext
): string[] {
  const { devicePrefix, macroPrefix, valueName } = context;
  const lengthCheck = returnWhen(
    `length != ${findMaxByteLength(characteristic)}`,
    WRONG_LENGTH
  );
  switch (characteristic.kind) {
    case "bool":
      return [
        ...lengthCheck,
        ...returnWhen("bytes[0] > 1", NOT_ALLOWED),
        `\t*${valueName} = bytes[0] == 1;`,
        "\treturn 0;",
      ];
    case "enum":
      return [
        ...lengthCheck,
        ...returnWhenAny(
          listEnumChecks(characteristic, "bytes[0]", context),
          NOT_ALLOWED
        ),
        `\t*${valueName} = (enum ${formatTypeName(characteristic.key, devicePrefix)})bytes[0];`,
        "\treturn 0;",
      ];
    case "text":
      return listTextDecode(context);
    case "struct":
      return listStructDecode(characteristic, context);
    case "array":
    case "series":
      return listItemListDecode(characteristic, context);
    case "flags":
      return listFlagsDecode(characteristic, context);
    default:
      return [
        ...lengthCheck,
        ...listReceivedNumber(
          characteristic.type,
          "0",
          listRawLimitChecks(characteristic, "received", macroPrefix),
          devicePrefix
        ),
        `\t*${valueName} = received;`,
        "\treturn 0;",
      ];
  }
}

export function declareCodecs(
  characteristic: Characteristic,
  deviceName: string
) {
  if (characteristic.kind === "command") {
    return [];
  }
  const context = {
    devicePrefix: deviceName,
    macroPrefix: formatMacroPrefix(characteristic.key, deviceName),
    valueName: nameCValue(characteristic),
  };
  const functionPrefix = formatTypeName(characteristic.key, deviceName);
  const cValue = describeCValue(characteristic, deviceName);
  const encode = isEncoded(characteristic)
    ? [
        `static inline int ${functionPrefix}_encode(uint8_t bytes[${context.macroPrefix}_MAX_BYTES], ${cValue.parameters.join(", ")})`,
        "{",
        ...listEncode(characteristic, context),
        "}",
      ]
    : [];
  const decode = isDecoded(characteristic)
    ? [
        `static inline int ${functionPrefix}_decode(const uint8_t *bytes, size_t length, ${cValue.decodeParameters.join(", ")})`,
        "{",
        ...listDecode(characteristic, context),
        "}",
      ]
    : [];
  return [...encode, ...decode];
}

function listUsedNumberTypes(characteristic: Characteristic): NumberTypeName[] {
  switch (characteristic.kind) {
    case "number":
    case "array":
      return [characteristic.type];
    case "series":
      return [characteristic.type, SERIES_SEQUENCE_TYPE];
    case "flags":
      return [findFlagsType(characteristic.bits.length)];
    case "struct":
      return characteristic.fields.flatMap((field) =>
        field.kind === "number" ? [field.type] : []
      );
    default:
      return [];
  }
}

export function listCodedNumberTypes(characteristics: Characteristic[]) {
  return new Set(
    characteristics
      .filter(
        (characteristic) =>
          isEncoded(characteristic) || isDecoded(characteristic)
      )
      .flatMap(listUsedNumberTypes)
  );
}

export function usesText(characteristics: Characteristic[]) {
  return characteristics.some(
    (characteristic): characteristic is TextCharacteristic =>
      characteristic.kind === "text"
  );
}

// Little-endian byte helpers, only for the widths the codecs use
export function declareByteHelpers(
  types: Set<NumberTypeName>,
  deviceName: string
) {
  const usesWidth = (byteLength: number) =>
    [...types].some((type) => NUMBER_TYPES[type].byteLength === byteLength);
  const usesFloat = types.has("f32");
  return [
    ...(usesWidth(2)
      ? [
          `static inline void ${deviceName}_put_le16(uint8_t *bytes, uint16_t value)`,
          "{",
          "\tbytes[0] = (uint8_t)value;",
          "\tbytes[1] = (uint8_t)(value >> 8);",
          "}",
          "",
          `static inline uint16_t ${deviceName}_get_le16(const uint8_t *bytes)`,
          "{",
          "\treturn (uint16_t)(bytes[0] | (bytes[1] << 8));",
          "}",
          "",
        ]
      : []),
    ...(usesWidth(4)
      ? [
          `static inline void ${deviceName}_put_le32(uint8_t *bytes, uint32_t value)`,
          "{",
          "\tbytes[0] = (uint8_t)value;",
          "\tbytes[1] = (uint8_t)(value >> 8);",
          "\tbytes[2] = (uint8_t)(value >> 16);",
          "\tbytes[3] = (uint8_t)(value >> 24);",
          "}",
          "",
          `static inline uint32_t ${deviceName}_get_le32(const uint8_t *bytes)`,
          "{",
          "\treturn (uint32_t)bytes[0] | ((uint32_t)bytes[1] << 8) | ((uint32_t)bytes[2] << 16) | ((uint32_t)bytes[3] << 24);",
          "}",
          "",
        ]
      : []),
    ...(usesFloat
      ? [
          `static inline void ${deviceName}_put_f32(uint8_t *bytes, float value)`,
          "{",
          "\tuint32_t bits;",
          "\tmemcpy(&bits, &value, sizeof bits);",
          `\t${deviceName}_put_le32(bytes, bits);`,
          "}",
          "",
          `static inline float ${deviceName}_get_f32(const uint8_t *bytes)`,
          "{",
          `\tconst uint32_t bits = ${deviceName}_get_le32(bytes);`,
          "\tfloat value;",
          "\tmemcpy(&value, &bits, sizeof value);",
          "\treturn value;",
          "}",
          "",
        ]
      : []),
  ];
}
