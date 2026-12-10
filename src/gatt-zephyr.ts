import { isDecoded } from "./c-codecs.ts";
import type { ValueCharacteristic } from "./c-values.ts";
import {
  formatChallengeMacro,
  formatCommandMacro,
  formatHexByte,
  formatMacroPrefix,
} from "./c-values.ts";
import {
  findPresentationFormat,
  isNotifiedOnChange,
  listEnvironmentalDescriptors,
} from "./descriptors.ts";
import {
  declareChallenge,
  declareDescriptorStruct,
  declareFixedDescriptor,
  declareSecretClearing,
  declareStoredValue,
  declareValueStruct,
  formatCString,
  formatDescriptorName,
  formatFunctionPrefix,
  formatGeneratedNote,
  formatSignature,
  isStoredForReads,
  isWrittenSecret,
  listDecodeAndCallBack,
  listEncodeInto,
  listServiceCharacteristics,
  listStoreChangedValue,
  listUseChallenge,
  listValueCharacteristics,
  splitUuid,
} from "./gatt-shared.ts";
import type { Characteristic, DeviceSchema, Service } from "./value-types.ts";
import {
  formatShortUuid,
  isConfirmedCommand,
  isPushed,
  isWritable,
} from "./value-types.ts";

const UNUSED_WRITE_PARAMETERS = ["conn", "attr", "flags"];

interface AttributeIndexes {
  serviceName: string;
  valueIndex: number;
}

function declareUuid(uuid: string, shortUuidMacro: string | undefined) {
  if (shortUuidMacro) {
    return `BT_UUID_DECLARE_16(${shortUuidMacro})`;
  }
  const [first, second, third, fourth, fifth] = splitUuid(uuid);
  return `BT_UUID_DECLARE_128(BT_UUID_128_ENCODE(0x${first}, 0x${second}, 0x${third}, 0x${fourth}, 0x${fifth}))`;
}

function formatServiceMacroPrefix(service: Service, deviceName: string) {
  return service.name === deviceName
    ? deviceName.toUpperCase()
    : formatMacroPrefix(service.name, deviceName);
}

function declareServiceUuid(service: Service, deviceName: string) {
  const macroPrefix = formatServiceMacroPrefix(service, deviceName);
  return declareUuid(
    service.uuid,
    service.shortUuid === undefined
      ? undefined
      : `${macroPrefix}_SERVICE_UUID16`
  );
}

function declareCharacteristicUuid(
  characteristic: Characteristic,
  deviceName: string
) {
  const macroPrefix = formatMacroPrefix(characteristic.key, deviceName);
  return declareUuid(
    characteristic.uuid,
    characteristic.standard ? `${macroPrefix}_UUID16` : undefined
  );
}

function formatWriteHandlerName(
  characteristic: Characteristic,
  deviceName: string
) {
  return `${deviceName}_write_${characteristic.key}`;
}

function formatChallengeReaderName(
  characteristic: Characteristic,
  deviceName: string
) {
  return `${deviceName}_read_${characteristic.key}_challenge`;
}

function formatReadHandlerName(
  characteristic: Characteristic,
  deviceName: string
) {
  if (isConfirmedCommand(characteristic)) {
    return formatChallengeReaderName(characteristic, deviceName);
  }
  return isStoredForReads(characteristic) ? `${deviceName}_read_value` : "NULL";
}

function listAttributes(characteristic: Characteristic, deviceName: string) {
  const macroPrefix = formatMacroPrefix(characteristic.key, deviceName);
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  const isStored = isStoredForReads(characteristic);
  return [
    `BT_GATT_CHARACTERISTIC(${declareCharacteristicUuid(characteristic, deviceName)}, ${macroPrefix}_ZEPHYR_PROPERTIES, ${macroPrefix}_ZEPHYR_PERMISSIONS, ${formatReadHandlerName(characteristic, deviceName)}, ${isWritable(characteristic) ? formatWriteHandlerName(characteristic, deviceName) : "NULL"}, ${isStored ? `&${functionPrefix}_value` : "NULL"})`,
    ...(isPushed(characteristic)
      ? [`BT_GATT_CCC(NULL, ${macroPrefix}_ZEPHYR_CCC_PERMISSIONS)`]
      : []),
    ...(characteristic.description
      ? [
          `BT_GATT_CUD(${formatCString(characteristic.description)}, BT_GATT_PERM_READ)`,
        ]
      : []),
    ...(findPresentationFormat(characteristic)
      ? [`BT_GATT_CPF(&${functionPrefix}_presentation)`]
      : []),
    ...listEnvironmentalDescriptors(characteristic).map(
      (descriptor) =>
        `BT_GATT_DESCRIPTOR(BT_UUID_DECLARE_16(${formatShortUuid(descriptor.shortUuid)}), BT_GATT_PERM_READ, ${deviceName}_read_descriptor, NULL, (void *)&${formatDescriptorName(characteristic, descriptor, deviceName)})`
    ),
  ];
}

// The characteristic value attribute sits right after its declaration
function findValueIndexes(schema: DeviceSchema) {
  const indexes = new Map<string, AttributeIndexes>();
  for (const { service, characteristics } of listServiceCharacteristics(
    schema
  )) {
    let attributeIndex = 1;
    for (const characteristic of characteristics) {
      indexes.set(characteristic.key, {
        serviceName: service.name,
        valueIndex: attributeIndex + 1,
      });
      attributeIndex += listAttributes(
        characteristic,
        schema.deviceName
      ).length;
      attributeIndex += 1;
    }
  }
  return indexes;
}

function formatServiceName(serviceName: string, deviceName: string) {
  return serviceName === deviceName
    ? `${deviceName}_service`
    : `${deviceName}_${serviceName}_service`;
}

function declareServices(schema: DeviceSchema) {
  const { deviceName } = schema;
  return listServiceCharacteristics(schema).flatMap(
    ({ service, characteristics }) => [
      `BT_GATT_SERVICE_DEFINE(${formatServiceName(service.name, deviceName)},`,
      [
        `BT_GATT_PRIMARY_SERVICE(${declareServiceUuid(service, deviceName)})`,
        ...characteristics.flatMap((characteristic) =>
          listAttributes(characteristic, deviceName)
        ),
      ]
        .map((attribute) => `\t${attribute}`)
        .join(",\n"),
      ");",
      "",
    ]
  );
}

function declarePresentation(
  characteristic: Characteristic,
  deviceName: string
) {
  const presentation = findPresentationFormat(characteristic);
  if (!presentation) {
    return [];
  }
  return [
    `static const struct bt_gatt_cpf ${formatFunctionPrefix(characteristic, deviceName)}_presentation = {`,
    `\t.format = ${formatHexByte(presentation.format)},`,
    `\t.exponent = ${presentation.exponent},`,
    `\t.unit = ${formatShortUuid(presentation.unit)},`,
    "\t.name_space = 0x01,",
    "\t.description = 0x0000,",
    "};",
    "",
  ];
}

function declareSharedFunctions(
  characteristics: Characteristic[],
  deviceName: string
) {
  const hasStoredValue = characteristics.some(isStoredForReads);
  const hasDecodedValue = characteristics.some(isDecoded);
  const hasFixedDescriptor = characteristics.some(
    (characteristic) => listEnvironmentalDescriptors(characteristic).length > 0
  );
  return [
    ...(hasFixedDescriptor
      ? [
          ...declareDescriptorStruct(deviceName),
          `static ssize_t ${deviceName}_read_descriptor(struct bt_conn *conn, const struct bt_gatt_attr *attr, void *buf, uint16_t len, uint16_t offset)`,
          "{",
          `\tconst struct ${deviceName}_descriptor *descriptor = attr->user_data;`,
          "\treturn bt_gatt_attr_read(conn, attr, buf, len, offset, descriptor->bytes, descriptor->length);",
          "}",
          "",
        ]
      : []),
    ...(hasStoredValue
      ? [
          ...declareValueStruct(deviceName),
          `static struct k_spinlock ${deviceName}_value_lock;`,
          "",
          `static bool ${deviceName}_store_value(struct ${deviceName}_value *value, const uint8_t *bytes, uint16_t length)`,
          "{",
          `\tk_spinlock_key_t key = k_spin_lock(&${deviceName}_value_lock);`,
          ...listStoreChangedValue(),
          `\tk_spin_unlock(&${deviceName}_value_lock, key);`,
          "\treturn is_changed;",
          "}",
          "",
          `static ssize_t ${deviceName}_read_value(struct bt_conn *conn, const struct bt_gatt_attr *attr, void *buf, uint16_t len, uint16_t offset)`,
          "{",
          `\tconst struct ${deviceName}_value *value = attr->user_data;`,
          `\tk_spinlock_key_t key = k_spin_lock(&${deviceName}_value_lock);`,
          "\tconst ssize_t read_length = value->is_set ? bt_gatt_attr_read(conn, attr, buf, len, offset, value->bytes, value->length) : BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);",
          `\tk_spin_unlock(&${deviceName}_value_lock, key);`,
          "\treturn read_length;",
          "}",
          "",
        ]
      : []),
    ...(hasDecodedValue
      ? [
          `static ssize_t ${deviceName}_write_error(int error)`,
          "{",
          "\treturn BT_GATT_ERR(error == -EMSGSIZE ? BT_ATT_ERR_INVALID_ATTRIBUTE_LEN : BT_ATT_ERR_VALUE_NOT_ALLOWED);",
          "}",
          "",
        ]
      : []),
  ];
}

function declareConfirmedCommand(
  characteristic: Characteristic,
  deviceName: string,
  writeOpening: string[]
) {
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  const challenge = `${functionPrefix}_challenge`;
  return [
    ...declareChallenge(characteristic, deviceName),
    `static ssize_t ${formatChallengeReaderName(characteristic, deviceName)}(struct bt_conn *conn, const struct bt_gatt_attr *attr, void *buf, uint16_t len, uint16_t offset)`,
    "{",
    `\tif (bt_rand(${challenge}, sizeof ${challenge}) != 0) {`,
    `\t\t${functionPrefix}_is_challenge_issued = false;`,
    "\t\treturn BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);",
    "\t}",
    `\t${functionPrefix}_is_challenge_issued = true;`,
    `\treturn bt_gatt_attr_read(conn, attr, buf, len, offset, ${challenge}, sizeof ${challenge});`,
    "}",
    "",
    ...writeOpening,
    ...listUseChallenge(
      characteristic,
      deviceName,
      "buf",
      `len == ${formatChallengeMacro(deviceName)}`
    ),
    "\tif (!is_length_right) {",
    "\t\treturn BT_GATT_ERR(BT_ATT_ERR_INVALID_ATTRIBUTE_LEN);",
    "\t}",
    "\tif (!is_confirmed) {",
    "\t\treturn BT_GATT_ERR(BT_ATT_ERR_VALUE_NOT_ALLOWED);",
    "\t}",
    `\t${deviceName}_on_${characteristic.key}();`,
    "\treturn len;",
    "}",
    "",
  ];
}

function declareWriteHandler(
  characteristic: Characteristic,
  deviceName: string
) {
  if (!isWritable(characteristic)) {
    return [];
  }
  const handlerName = formatWriteHandlerName(characteristic, deviceName);
  const opening = [
    `static ssize_t ${handlerName}(struct bt_conn *conn, const struct bt_gatt_attr *attr, const void *buf, uint16_t len, uint16_t offset, uint8_t flags)`,
    "{",
    ...UNUSED_WRITE_PARAMETERS.map(
      (parameter) => `\tARG_UNUSED(${parameter});`
    ),
    "\tif (offset != 0) {",
    "\t\treturn BT_GATT_ERR(BT_ATT_ERR_INVALID_OFFSET);",
    "\t}",
  ];
  if (isConfirmedCommand(characteristic)) {
    return declareConfirmedCommand(characteristic, deviceName, opening);
  }
  if (characteristic.kind === "command") {
    return [
      ...opening,
      "\tif (len != 1) {",
      "\t\treturn BT_GATT_ERR(BT_ATT_ERR_INVALID_ATTRIBUTE_LEN);",
      "\t}",
      `\tif (*(const uint8_t *)buf != ${formatCommandMacro(deviceName)}) {`,
      "\t\treturn BT_GATT_ERR(BT_ATT_ERR_VALUE_NOT_ALLOWED);",
      "\t}",
      `\t${deviceName}_on_${characteristic.key}();`,
      "\treturn len;",
      "}",
      "",
    ];
  }
  const { decode, checkError, callBack } = listDecodeAndCallBack(
    characteristic,
    deviceName,
    "buf",
    "len"
  );
  return [
    ...opening,
    ...decode,
    ...checkError,
    ...(isStoredForReads(characteristic)
      ? [
          `\t${deviceName}_store_value(&${formatFunctionPrefix(characteristic, deviceName)}_value, buf, len);`,
        ]
      : []),
    ...callBack,
    "\treturn len;",
    "}",
    "",
  ];
}

function formatValueAttribute(
  characteristic: Characteristic,
  deviceName: string,
  indexes: Map<string, AttributeIndexes>
) {
  const attributeIndexes = indexes.get(characteristic.key);
  if (!attributeIndexes) {
    return "NULL";
  }
  return `&${formatServiceName(attributeIndexes.serviceName, deviceName)}.attrs[${attributeIndexes.valueIndex}]`;
}

function listStore(characteristic: ValueCharacteristic, deviceName: string) {
  return isStoredForReads(characteristic)
    ? [
        `\t${deviceName}_store_value(&${formatFunctionPrefix(characteristic, deviceName)}_value, bytes, (uint16_t)length);`,
      ]
    : [];
}

function defineSet(characteristic: ValueCharacteristic, deviceName: string) {
  return [
    formatSignature(characteristic, deviceName, "set"),
    "{",
    ...listEncodeInto(characteristic, deviceName),
    ...listStore(characteristic, deviceName),
    "\treturn 0;",
    "}",
    "",
  ];
}

function listStoreUnlessUnchanged(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  return [
    `\tif (!${deviceName}_store_value(&${formatFunctionPrefix(characteristic, deviceName)}_value, bytes, (uint16_t)length)) {`,
    "\t\treturn 0;",
    "\t}",
  ];
}

function defineNotify(
  characteristic: ValueCharacteristic,
  deviceName: string,
  valueAttribute: string
) {
  return [
    formatSignature(characteristic, deviceName, "notify"),
    "{",
    ...listEncodeInto(characteristic, deviceName),
    ...(isNotifiedOnChange(characteristic)
      ? listStoreUnlessUnchanged(characteristic, deviceName)
      : listStore(characteristic, deviceName)),
    `\treturn bt_gatt_notify(NULL, ${valueAttribute}, bytes, (uint16_t)length);`,
    "}",
    "",
  ];
}

// One indication waits for its confirmation per connection, so each connection has its own params
function declareIndicationHelper(deviceName: string) {
  return [
    `struct ${deviceName}_indication {`,
    "\tconst struct bt_gatt_attr *attr;",
    "\tstruct bt_gatt_indicate_params *params;",
    "\tatomic_t *waiting;",
    "\tbt_gatt_indicate_params_destroy_t end;",
    "\tuint8_t *slots;",
    "\tsize_t slot_size;",
    "\tconst uint8_t *bytes;",
    "\tuint16_t length;",
    "\tint result;",
    "};",
    "",
    `static void ${deviceName}_indicate_connection(struct bt_conn *conn, void *user_data)`,
    "{",
    `\tstruct ${deviceName}_indication *indication = user_data;`,
    "\tconst uint8_t index = bt_conn_index(conn);",
    "\tif (!bt_gatt_is_subscribed(conn, indication->attr, BT_GATT_CCC_INDICATE)) {",
    "\t\treturn;",
    "\t}",
    "\tint result = -EBUSY;",
    "\tif (!atomic_test_and_set_bit(indication->waiting, index)) {",
    "\t\tuint8_t *slot = &indication->slots[index * indication->slot_size];",
    "\t\tmemcpy(slot, indication->bytes, indication->length);",
    "\t\tindication->params[index] = (struct bt_gatt_indicate_params){",
    "\t\t\t.attr = indication->attr,",
    "\t\t\t.destroy = indication->end,",
    "\t\t\t.data = slot,",
    "\t\t\t.len = indication->length,",
    "\t\t};",
    "\t\tresult = bt_gatt_indicate(conn, &indication->params[index]);",
    "\t\tif (result != 0) {",
    "\t\t\tatomic_clear_bit(indication->waiting, index);",
    "\t\t}",
    "\t}",
    "\tif (result != 0 || indication->result == -ENOTCONN) {",
    "\t\tindication->result = result;",
    "\t}",
    "}",
    "",
  ];
}

function defineIndicate(
  characteristic: ValueCharacteristic,
  deviceName: string,
  valueAttribute: string
) {
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  const macroPrefix = formatMacroPrefix(characteristic.key, deviceName);
  return [
    `static struct bt_gatt_indicate_params ${functionPrefix}_indications[CONFIG_BT_MAX_CONN];`,
    `static ATOMIC_DEFINE(${functionPrefix}_waiting, CONFIG_BT_MAX_CONN);`,
    `static uint8_t ${functionPrefix}_indicated[CONFIG_BT_MAX_CONN][${macroPrefix}_MAX_BYTES];`,
    "",
    `static void ${functionPrefix}_end_indication(struct bt_gatt_indicate_params *params)`,
    "{",
    `\tatomic_clear_bit(${functionPrefix}_waiting, (int)(params - ${functionPrefix}_indications));`,
    "}",
    "",
    formatSignature(characteristic, deviceName, "indicate"),
    "{",
    ...listEncodeInto(characteristic, deviceName),
    ...listStore(characteristic, deviceName),
    `\tstruct ${deviceName}_indication indication = {`,
    `\t\t.attr = ${valueAttribute},`,
    `\t\t.params = ${functionPrefix}_indications,`,
    `\t\t.waiting = ${functionPrefix}_waiting,`,
    `\t\t.end = ${functionPrefix}_end_indication,`,
    `\t\t.slots = &${functionPrefix}_indicated[0][0],`,
    `\t\t.slot_size = ${macroPrefix}_MAX_BYTES,`,
    "\t\t.bytes = bytes,",
    "\t\t.length = (uint16_t)length,",
    "\t\t.result = -ENOTCONN,",
    "\t};",
    `\tbt_conn_foreach(BT_CONN_TYPE_LE, ${deviceName}_indicate_connection, &indication);`,
    "\treturn indication.result;",
    "}",
    "",
  ];
}

function definePublicFunctions(
  characteristic: ValueCharacteristic,
  deviceName: string,
  indexes: Map<string, AttributeIndexes>
) {
  const valueAttribute = formatValueAttribute(
    characteristic,
    deviceName,
    indexes
  );
  const { access } = characteristic;
  return [
    ...(access.includes("read") && !isPushed(characteristic)
      ? defineSet(characteristic, deviceName)
      : []),
    ...(access.includes("notify")
      ? defineNotify(characteristic, deviceName, valueAttribute)
      : []),
    ...(access.includes("indicate")
      ? defineIndicate(characteristic, deviceName, valueAttribute)
      : []),
  ];
}

export function generateZephyrGatt(
  schema: DeviceSchema,
  schemaFileName: string
) {
  const { deviceName, characteristics } = schema;
  const valueCharacteristics = listValueCharacteristics(characteristics);
  const indexes = findValueIndexes(schema);
  const hasIndication = characteristics.some((characteristic) =>
    characteristic.access.includes("indicate")
  );
  return [
    formatGeneratedNote(schemaFileName),
    `/* Zephyr GATT services for ${deviceName}: build this file with CONFIG_BT_PERIPHERAL=y, and leave CONFIG_BT_BAS, CONFIG_BT_DIS, CONFIG_BT_HRS, CONFIG_BT_IAS and CONFIG_BT_TPS off */`,
    "",
    "#include <errno.h>",
    "#include <string.h>",
    "",
    "#include <zephyr/bluetooth/conn.h>",
    ...(characteristics.some(isConfirmedCommand)
      ? ["#include <zephyr/bluetooth/crypto.h>"]
      : []),
    "#include <zephyr/bluetooth/gatt.h>",
    "#include <zephyr/bluetooth/uuid.h>",
    "#include <zephyr/kernel.h>",
    "#include <zephyr/sys/atomic.h>",
    "",
    `#include "${deviceName}.h"`,
    "",
    ...declareSharedFunctions(characteristics, deviceName),
    ...(characteristics.some(isWrittenSecret)
      ? declareSecretClearing(deviceName)
      : []),
    ...valueCharacteristics
      .filter(isStoredForReads)
      .flatMap((characteristic) =>
        declareStoredValue(characteristic, deviceName)
      ),
    ...characteristics.flatMap((characteristic) =>
      declarePresentation(characteristic, deviceName)
    ),
    ...characteristics.flatMap((characteristic) =>
      listEnvironmentalDescriptors(characteristic).flatMap((descriptor) =>
        declareFixedDescriptor(characteristic, descriptor, deviceName)
      )
    ),
    ...characteristics.flatMap((characteristic) =>
      declareWriteHandler(characteristic, deviceName)
    ),
    ...declareServices(schema),
    ...(hasIndication ? declareIndicationHelper(deviceName) : []),
    ...valueCharacteristics.flatMap((characteristic) =>
      definePublicFunctions(characteristic, deviceName, indexes)
    ),
  ].join("\n");
}
