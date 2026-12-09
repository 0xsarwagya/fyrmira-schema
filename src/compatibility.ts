import type { Characteristic, DeviceSchema, Security } from "./value-types.ts";
import {
  describeScaledNumber,
  describeType,
  findRangeInUnit,
  isWritable,
} from "./value-types.ts";

export interface SchemaChange {
  isBreaking: boolean;
  key: string;
  message: string;
}

const SECURITY_STRENGTH: Record<Security, number> = {
  none: 0,
  encrypted: 1,
  authenticated: 2,
};

function createBreakingChange(key: string, message: string): SchemaChange {
  return { key, isBreaking: true, message };
}

function createCompatibleChange(key: string, message: string): SchemaChange {
  return { key, isBreaking: false, message };
}

// Two characteristics with the same layout read the same bytes the same way
function describeLayout(characteristic: Characteristic) {
  if (characteristic.kind === "number") {
    return describeScaledNumber(characteristic);
  }
  if (characteristic.kind === "text") {
    return characteristic.isSecret ? "secret" : "string";
  }
  if (characteristic.kind === "struct") {
    return characteristic.fields
      .map(
        (field) =>
          `${field.name}: ${field.kind === "bool" ? "bool" : describeScaledNumber(field)}`
      )
      .join("; ");
  }
  return characteristic.kind;
}

function compareEnumValues(
  previousValues: string[],
  currentValues: string[],
  key: string
): SchemaChange[] {
  const isExtended = previousValues.every(
    (value, index) => currentValues[index] === value
  );
  if (!isExtended) {
    return [
      createBreakingChange(
        key,
        `${key}'s values were removed or reordered, so a byte means a different value on each side`
      ),
    ];
  }
  const addedValues = currentValues.slice(previousValues.length);
  return addedValues.length > 0
    ? [
        createCompatibleChange(
          key,
          `${key} has new values (${addedValues.join(", ")}); older apps read them as undefined`
        ),
      ]
    : [];
}

function compareAccess(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  const { key } = current;
  const removedAccess = previous.access.filter(
    (access) => !current.access.includes(access)
  );
  const addedAccess = current.access.filter(
    (access) => !previous.access.includes(access)
  );
  return [
    ...(removedAccess.length > 0
      ? [
          createBreakingChange(
            key,
            `${key} no longer allows ${removedAccess.join(", ")}, so apps that use it fail`
          ),
        ]
      : []),
    ...(addedAccess.length > 0
      ? [
          createCompatibleChange(
            key,
            `${key} now allows ${addedAccess.join(", ")}; older firmware doesn't`
          ),
        ]
      : []),
  ];
}

function compareSecurity(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  const strengthChange =
    SECURITY_STRENGTH[current.security] - SECURITY_STRENGTH[previous.security];
  if (strengthChange > 0) {
    return [
      createBreakingChange(
        current.key,
        `${current.key} now needs ${current.security} security, so apps that don't pair that way first fail`
      ),
    ];
  }
  if (strengthChange < 0) {
    return [
      createCompatibleChange(
        current.key,
        `${current.key} now needs ${current.security} security instead of ${previous.security}`
      ),
    ];
  }
  return [];
}

function compareLimits(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  const { key } = current;
  if (previous.kind === "number" && current.kind === "number") {
    const previousRange = findRangeInUnit(previous);
    const currentRange = findRangeInUnit(current);
    const isNarrowed =
      currentRange.minimum > previousRange.minimum ||
      currentRange.maximum < previousRange.maximum;
    const description = `${key} now allows ${currentRange.minimum} to ${currentRange.maximum} instead of ${previousRange.minimum} to ${previousRange.maximum}`;
    if (isNarrowed && isWritable(current)) {
      return [
        createBreakingChange(
          key,
          `${description}, so older apps can write values this firmware refuses`
        ),
      ];
    }
    if (
      currentRange.minimum !== previousRange.minimum ||
      currentRange.maximum !== previousRange.maximum
    ) {
      return [createCompatibleChange(key, description)];
    }
  }
  if (
    previous.kind === "text" &&
    current.kind === "text" &&
    previous.maxLength !== current.maxLength
  ) {
    const description = `${key} now takes up to ${current.maxLength} bytes instead of ${previous.maxLength}`;
    const isShortened = current.maxLength < previous.maxLength;
    return [
      isShortened && isWritable(current)
        ? createBreakingChange(
            key,
            `${description}, so older apps can send text this firmware refuses`
          )
        : createCompatibleChange(key, description),
    ];
  }
  return [];
}

function compareCharacteristic(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  const { key } = current;
  if (previous.uuid !== current.uuid) {
    return [
      createBreakingChange(
        key,
        `${key}'s UUID changed, so apps built for one firmware can't find it on the other`
      ),
    ];
  }
  if (
    previous.kind !== current.kind ||
    describeLayout(previous) !== describeLayout(current)
  ) {
    const change =
      previous.kind === "struct" && current.kind === "struct"
        ? "fields changed"
        : `type changed from ${describeType(previous)} to ${describeType(current)}`;
    return [
      createBreakingChange(
        key,
        `${key}'s ${change}, so the two sides read its bytes differently`
      ),
    ];
  }
  return [
    ...(previous.kind === "enum" && current.kind === "enum"
      ? compareEnumValues(previous.values, current.values, key)
      : []),
    ...compareAccess(previous, current),
    ...compareSecurity(previous, current),
    ...compareLimits(previous, current),
  ];
}

function compareServices(
  previous: DeviceSchema,
  current: DeviceSchema
): SchemaChange[] {
  const previousService = previous.services.find(
    (service) => service.name === previous.deviceName
  );
  const currentService = current.services.find(
    (service) => service.name === current.deviceName
  );
  if (
    !(previousService && currentService) ||
    previousService.uuid === currentService.uuid
  ) {
    return [];
  }
  return [
    createBreakingChange(
      "service",
      `The ${currentService.title} service's UUID changed, so apps built for one firmware can't find the other`
    ),
  ];
}

function compareFirmwareUpdates(
  previous: DeviceSchema,
  current: DeviceSchema
): SchemaChange[] {
  if (previous.firmwareUpdate && !current.firmwareUpdate) {
    return [
      createBreakingChange(
        "dfu",
        "Firmware updates over Bluetooth were removed, so the app can no longer update this firmware"
      ),
    ];
  }
  if (!previous.firmwareUpdate && current.firmwareUpdate) {
    return [
      createCompatibleChange(
        "dfu",
        "Firmware updates over Bluetooth are new; older firmware has to be updated another way once"
      ),
    ];
  }
  return [];
}

export function compareSchemas(
  previous: DeviceSchema,
  current: DeviceSchema
): SchemaChange[] {
  const currentByKey = new Map(
    current.characteristics.map((characteristic) => [
      characteristic.key,
      characteristic,
    ])
  );
  const previousKeys = new Set(
    previous.characteristics.map((characteristic) => characteristic.key)
  );
  return [
    ...compareServices(previous, current),
    ...previous.characteristics.flatMap((characteristic) => {
      const currentCharacteristic = currentByKey.get(characteristic.key);
      if (!currentCharacteristic) {
        return [
          createBreakingChange(
            characteristic.key,
            `${characteristic.key} was removed, so apps that use it fail with this firmware`
          ),
        ];
      }
      return compareCharacteristic(characteristic, currentCharacteristic);
    }),
    ...current.characteristics
      .filter((characteristic) => !previousKeys.has(characteristic.key))
      .map((characteristic) =>
        createCompatibleChange(
          characteristic.key,
          `${characteristic.key} is new; apps should check the firmware version before using it`
        )
      ),
    ...compareFirmwareUpdates(previous, current),
  ];
}
