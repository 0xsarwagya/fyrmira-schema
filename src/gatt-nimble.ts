import { isDecoded } from "./c-codecs.ts";
import type { ValueCharacteristic } from "./c-values.ts";
import {
  formatChallengeMacro,
  formatCommandMacro,
  formatMacroPrefix,
} from "./c-values.ts";
import type { FixedDescriptor } from "./descriptors.ts";
import {
  encodePresentationFormat,
  findPresentationFormat,
  isNotifiedOnChange,
  listEnvironmentalDescriptors,
  PRESENTATION_FORMAT_UUID,
  USER_DESCRIPTION_UUID,
} from "./descriptors.ts";
import {
  declareChallenge,
  declareDescriptorStruct,
  declareFixedDescriptor,
  declareSecretClearing,
  declareStoredValue,
  declareValueStruct,
  findLongestByteLength,
  formatCString,
  formatDescriptorName,
  formatFunctionPrefix,
  formatGeneratedNote,
  formatSignature,
  isWrittenSecret,
  listClearSecret,
  listDecodeAndCallBack,
  listEncodeInto,
  listServiceCharacteristics,
  listStoreChangedValue,
  listUseChallenge,
  listUuidBytesLittleEndian,
  listValueCharacteristics,
} from "./gatt-shared.ts";
import type { Characteristic, DeviceSchema, Service } from "./value-types.ts";
import {
  formatShortUuid,
  isConfirmedCommand,
  isPushed,
  isWritable,
} from "./value-types.ts";

const ACCESS_PARAMETERS =
  "uint16_t conn_handle, uint16_t attr_handle, struct ble_gatt_access_ctxt *ctxt, void *arg";

// NimBLE reads a pushed value through its access callback, so it keeps those too
function isStored(characteristic: Characteristic) {
  return characteristic.access.includes("read") || isPushed(characteristic);
}

function declareUuid(uuid: string, shortUuidMacro: string | undefined) {
  return shortUuidMacro
    ? `BLE_UUID16_DECLARE(${shortUuidMacro})`
    : `BLE_UUID128_DECLARE(${listUuidBytesLittleEndian(uuid).join(", ")})`;
}

function declareServiceUuid(service: Service, deviceName: string) {
  const macroPrefix =
    service.name === deviceName
      ? deviceName.toUpperCase()
      : formatMacroPrefix(service.name, deviceName);
  return declareUuid(
    service.uuid,
    service.shortUuid === undefined
      ? undefined
      : `${macroPrefix}_SERVICE_UUID16`
  );
}

function formatAccessName(characteristic: Characteristic, deviceName: string) {
  return isWritable(characteristic)
    ? `${deviceName}_access_${characteristic.key}`
    : `${deviceName}_read_value`;
}

// The presentation format and the Environmental Sensing descriptors are constant bytes
function listFixedDescriptors(
  characteristic: Characteristic
): FixedDescriptor[] {
  const presentation = findPresentationFormat(characteristic);
  return [
    ...(presentation
      ? [
          {
            name: "presentation",
            shortUuid: PRESENTATION_FORMAT_UUID,
            bytes: encodePresentationFormat(presentation),
          },
        ]
      : []),
    ...listEnvironmentalDescriptors(characteristic),
  ];
}

function listDescriptors(characteristic: Characteristic, deviceName: string) {
  return [
    ...(characteristic.description
      ? [
          `{ .uuid = BLE_UUID16_DECLARE(${formatShortUuid(USER_DESCRIPTION_UUID)}), .att_flags = BLE_ATT_F_READ, .access_cb = ${deviceName}_read_description, .arg = (void *)${formatCString(characteristic.description)} },`,
        ]
      : []),
    ...listFixedDescriptors(characteristic).map(
      (descriptor) =>
        `{ .uuid = BLE_UUID16_DECLARE(${formatShortUuid(descriptor.shortUuid)}), .att_flags = BLE_ATT_F_READ, .access_cb = ${deviceName}_read_descriptor, .arg = (void *)&${formatDescriptorName(characteristic, descriptor, deviceName)} },`
    ),
  ];
}

function declareCharacteristic(
  characteristic: Characteristic,
  deviceName: string
) {
  const macroPrefix = formatMacroPrefix(characteristic.key, deviceName);
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  const descriptors = listDescriptors(characteristic, deviceName);
  return [
    "\t\t\t{",
    `\t\t\t\t.uuid = ${declareUuid(characteristic.uuid, characteristic.standard ? `${macroPrefix}_UUID16` : undefined)},`,
    `\t\t\t\t.access_cb = ${formatAccessName(characteristic, deviceName)},`,
    ...(isStored(characteristic) && !isWritable(characteristic)
      ? [`\t\t\t\t.arg = &${functionPrefix}_value,`]
      : []),
    ...(descriptors.length > 0
      ? [
          "\t\t\t\t.descriptors = (struct ble_gatt_dsc_def[]) {",
          ...descriptors.map((descriptor) => `\t\t\t\t\t${descriptor}`),
          "\t\t\t\t\t{ 0 },",
          "\t\t\t\t},",
        ]
      : []),
    `\t\t\t\t.flags = ${macroPrefix}_NIMBLE_FLAGS,`,
    ...(isPushed(characteristic)
      ? [`\t\t\t\t.val_handle = &${functionPrefix}_handle,`]
      : []),
    "\t\t\t},",
  ];
}

function declareServices(schema: DeviceSchema) {
  const { deviceName } = schema;
  return [
    `static const struct ble_gatt_svc_def ${deviceName}_services[] = {`,
    ...listServiceCharacteristics(schema).flatMap(
      ({ service, characteristics }) => [
        "\t{",
        "\t\t.type = BLE_GATT_SVC_TYPE_PRIMARY,",
        `\t\t.uuid = ${declareServiceUuid(service, deviceName)},`,
        "\t\t.characteristics = (struct ble_gatt_chr_def[]) {",
        ...characteristics.flatMap((characteristic) =>
          declareCharacteristic(characteristic, deviceName)
        ),
        "\t\t\t{ 0 },",
        "\t\t},",
        "\t},",
      ]
    ),
    "\t{ 0 },",
    "};",
    "",
  ];
}

function declareSharedFunctions(
  characteristics: Characteristic[],
  deviceName: string
) {
  const storedCharacteristics =
    listValueCharacteristics(characteristics).filter(isStored);
  const hasFixedDescriptor = characteristics.some(
    (characteristic) => listFixedDescriptors(characteristic).length > 0
  );
  const hasDescription = characteristics.some(
    (characteristic) => characteristic.description !== undefined
  );
  const hasReadOnlyValue = storedCharacteristics.some(
    (characteristic) => !isWritable(characteristic)
  );
  return [
    ...(storedCharacteristics.length > 0
      ? [
          ...declareValueStruct(deviceName),
          `#define ${deviceName.toUpperCase()}_LONGEST_STORED_VALUE ${findLongestByteLength(storedCharacteristics)}`,
          "",
          `static bool ${deviceName}_store_value(struct ${deviceName}_value *value, const uint8_t *bytes, uint16_t length)`,
          "{",
          "\tconst uint32_t context = ble_npl_hw_enter_critical();",
          ...listStoreChangedValue(),
          "\tble_npl_hw_exit_critical(context);",
          "\treturn is_changed;",
          "}",
          "",
          `static int ${deviceName}_append_value(struct os_mbuf *om, const struct ${deviceName}_value *value)`,
          "{",
          `\tuint8_t bytes[${deviceName.toUpperCase()}_LONGEST_STORED_VALUE];`,
          "\tconst uint32_t context = ble_npl_hw_enter_critical();",
          "\tconst bool is_set = value->is_set;",
          "\tconst uint16_t length = value->length;",
          "\tmemcpy(bytes, value->bytes, length);",
          "\tble_npl_hw_exit_critical(context);",
          "\tif (!is_set) {",
          "\t\treturn BLE_ATT_ERR_UNLIKELY;",
          "\t}",
          "\treturn os_mbuf_append(om, bytes, length) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;",
          "}",
          "",
        ]
      : []),
    ...(hasReadOnlyValue
      ? [
          `static int ${deviceName}_read_value(${ACCESS_PARAMETERS})`,
          "{",
          "\t(void)conn_handle;",
          "\t(void)attr_handle;",
          `\treturn ${deviceName}_append_value(ctxt->om, arg);`,
          "}",
          "",
        ]
      : []),
    ...(hasDescription
      ? [
          `static int ${deviceName}_read_description(${ACCESS_PARAMETERS})`,
          "{",
          "\t(void)conn_handle;",
          "\t(void)attr_handle;",
          "\tconst char *description = arg;",
          "\treturn os_mbuf_append(ctxt->om, description, (uint16_t)strlen(description)) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;",
          "}",
          "",
        ]
      : []),
    ...(hasFixedDescriptor
      ? [
          ...declareDescriptorStruct(deviceName),
          `static int ${deviceName}_read_descriptor(${ACCESS_PARAMETERS})`,
          "{",
          "\t(void)conn_handle;",
          "\t(void)attr_handle;",
          `\tconst struct ${deviceName}_descriptor *descriptor = arg;`,
          "\treturn os_mbuf_append(ctxt->om, descriptor->bytes, descriptor->length) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;",
          "}",
          "",
        ]
      : []),
    ...(characteristics.some(isDecoded)
      ? [
          `static int ${deviceName}_write_error(int error)`,
          "{",
          "\treturn error == -EMSGSIZE ? BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN : BLE_ATT_ERR_VALUE_NOT_ALLOWED;",
          "}",
          "",
        ]
      : []),
  ];
}

function declareCharacteristicState(
  characteristic: Characteristic,
  deviceName: string
) {
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  return [
    ...(characteristic.kind !== "command" && isStored(characteristic)
      ? declareStoredValue(characteristic, deviceName)
      : []),
    ...(isPushed(characteristic)
      ? [`static uint16_t ${functionPrefix}_handle;`, ""]
      : []),
    ...listFixedDescriptors(characteristic).flatMap((descriptor) =>
      declareFixedDescriptor(characteristic, descriptor, deviceName)
    ),
    ...(isConfirmedCommand(characteristic)
      ? declareChallenge(characteristic, deviceName)
      : []),
  ];
}

function listConfirmedCommandAccess(
  characteristic: Characteristic,
  deviceName: string
) {
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  const challenge = `${functionPrefix}_challenge`;
  return [
    "\tif (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {",
    `\t\tesp_fill_random(${challenge}, sizeof ${challenge});`,
    `\t\t${functionPrefix}_is_challenge_issued = true;`,
    `\t\treturn os_mbuf_append(ctxt->om, ${challenge}, sizeof ${challenge}) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;`,
    "\t}",
    `\tuint8_t bytes[${formatChallengeMacro(deviceName)}];`,
    "\tuint16_t length;",
    "\tconst bool is_copied = ble_hs_mbuf_to_flat(ctxt->om, bytes, sizeof bytes, &length) == 0;",
    ...listUseChallenge(
      characteristic,
      deviceName,
      "bytes",
      "is_copied && length == sizeof bytes"
    ),
    "\tif (!is_length_right) {",
    "\t\treturn BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;",
    "\t}",
    "\tif (!is_confirmed) {",
    "\t\treturn BLE_ATT_ERR_VALUE_NOT_ALLOWED;",
    "\t}",
  ];
}

function listPlainCommandAccess(deviceName: string) {
  return [
    "\tuint8_t command;",
    "\tuint16_t length;",
    "\tif (ble_hs_mbuf_to_flat(ctxt->om, &command, sizeof command, &length) != 0 || length != sizeof command) {",
    "\t\treturn BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;",
    "\t}",
    `\tif (command != ${formatCommandMacro(deviceName)}) {`,
    "\t\treturn BLE_ATT_ERR_VALUE_NOT_ALLOWED;",
    "\t}",
  ];
}

function declareAccess(characteristic: Characteristic, deviceName: string) {
  if (!isWritable(characteristic)) {
    return [];
  }
  const opening = [
    `static int ${formatAccessName(characteristic, deviceName)}(${ACCESS_PARAMETERS})`,
    "{",
    "\t(void)conn_handle;",
    "\t(void)attr_handle;",
    "\t(void)arg;",
  ];
  if (characteristic.kind === "command") {
    return [
      ...opening,
      ...(characteristic.isConfirmed
        ? listConfirmedCommandAccess(characteristic, deviceName)
        : listPlainCommandAccess(deviceName)),
      `\t${deviceName}_on_${characteristic.key}();`,
      "\treturn 0;",
      "}",
      "",
    ];
  }
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  const macroPrefix = formatMacroPrefix(characteristic.key, deviceName);
  const { decode, checkError, callBack } = listDecodeAndCallBack(
    characteristic,
    deviceName,
    "bytes",
    "length"
  );
  const clearReceivedBytes = listClearSecret(
    characteristic,
    deviceName,
    "bytes"
  );
  return [
    ...opening,
    ...(isStored(characteristic)
      ? [
          "\tif (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {",
          `\t\treturn ${deviceName}_append_value(ctxt->om, &${functionPrefix}_value);`,
          "\t}",
        ]
      : []),
    `\tuint8_t bytes[${macroPrefix}_MAX_BYTES];`,
    "\tuint16_t length;",
    "\tif (ble_hs_mbuf_to_flat(ctxt->om, bytes, sizeof bytes, &length) != 0) {",
    ...clearReceivedBytes.map((line) => `\t${line}`),
    "\t\treturn BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;",
    "\t}",
    ...decode,
    ...clearReceivedBytes,
    ...checkError,
    ...(isStored(characteristic)
      ? [
          `\t${deviceName}_store_value(&${functionPrefix}_value, bytes, length);`,
        ]
      : []),
    ...callBack,
    "\treturn 0;",
    "}",
    "",
  ];
}

function listEncodeAndStore(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  return [
    ...listEncodeInto(characteristic, deviceName),
    `\t${deviceName}_store_value(&${functionPrefix}_value, bytes, (uint16_t)length);`,
  ];
}

function defineSet(characteristic: ValueCharacteristic, deviceName: string) {
  return [
    formatSignature(characteristic, deviceName, "set"),
    "{",
    ...listEncodeAndStore(characteristic, deviceName),
    "\treturn 0;",
    "}",
    "",
  ];
}

function listEncodeAndStoreUnlessUnchanged(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  return [
    ...listEncodeInto(characteristic, deviceName),
    `\tif (!${deviceName}_store_value(&${functionPrefix}_value, bytes, (uint16_t)length)) {`,
    "\t\treturn 0;",
    "\t}",
  ];
}

// NimBLE notifies or indicates each subscribed app with the stored value
function definePush(
  characteristic: ValueCharacteristic,
  deviceName: string,
  action: string
) {
  const functionPrefix = formatFunctionPrefix(characteristic, deviceName);
  const isSkippedWhenUnchanged =
    action === "notify" && isNotifiedOnChange(characteristic);
  return [
    formatSignature(characteristic, deviceName, action),
    "{",
    ...(isSkippedWhenUnchanged
      ? listEncodeAndStoreUnlessUnchanged(characteristic, deviceName)
      : listEncodeAndStore(characteristic, deviceName)),
    `\tble_gatts_chr_updated(${functionPrefix}_handle);`,
    "\treturn 0;",
    "}",
    "",
  ];
}

function definePublicFunctions(
  characteristic: ValueCharacteristic,
  deviceName: string
) {
  const { access } = characteristic;
  return [
    ...(access.includes("read") && !isPushed(characteristic)
      ? defineSet(characteristic, deviceName)
      : []),
    ...(access.includes("notify")
      ? definePush(characteristic, deviceName, "notify")
      : []),
    ...(access.includes("indicate")
      ? definePush(characteristic, deviceName, "indicate")
      : []),
  ];
}

export function generateNimbleGatt(
  schema: DeviceSchema,
  schemaFileName: string
) {
  const { deviceName, characteristics } = schema;
  return [
    formatGeneratedNote(schemaFileName),
    `/* NimBLE GATT services for ${deviceName} on ESP-IDF: call ${deviceName}_nimble_register(), and don't also register NimBLE's own copy of a SIG service it holds, such as ble_svc_bas or ble_svc_dis */`,
    "",
    "#include <errno.h>",
    "#include <string.h>",
    "",
    ...(characteristics.some(isConfirmedCommand)
      ? ['#include "esp_random.h"']
      : []),
    '#include "host/ble_hs.h"',
    '#include "nimble/nimble_npl.h"',
    "",
    `#include "${deviceName}.h"`,
    "",
    ...declareSharedFunctions(characteristics, deviceName),
    ...(characteristics.some(isWrittenSecret)
      ? declareSecretClearing(deviceName)
      : []),
    ...characteristics.flatMap((characteristic) =>
      declareCharacteristicState(characteristic, deviceName)
    ),
    ...characteristics.flatMap((characteristic) =>
      declareAccess(characteristic, deviceName)
    ),
    ...declareServices(schema),
    `int ${deviceName}_nimble_register(void)`,
    "{",
    `\tconst int error = ble_gatts_count_cfg(${deviceName}_services);`,
    "\tif (error != 0) {",
    "\t\treturn error;",
    "\t}",
    `\treturn ble_gatts_add_svcs(${deviceName}_services);`,
    "}",
    "",
    ...listValueCharacteristics(characteristics).flatMap((characteristic) =>
      definePublicFunctions(characteristic, deviceName)
    ),
  ].join("\n");
}
