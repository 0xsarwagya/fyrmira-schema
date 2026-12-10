import { describeMeasurement } from "./descriptors.ts";
import type {
  Characteristic,
  DeviceSchema,
  LimitedNumber,
  Security,
} from "./value-types.ts";
import {
  describeScaledNumber,
  describeType,
  findFlagsType,
  findInstances,
  findRangeInUnit,
  isPushed,
  isWritable,
} from "./value-types.ts";

interface Lengths {
  maxLength: number;
  minLength: number;
}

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
  if (
    characteristic.kind === "number" ||
    characteristic.kind === "array" ||
    characteristic.kind === "series"
  ) {
    return describeScaledNumber(characteristic);
  }
  if (characteristic.kind === "flags") {
    return findFlagsType(characteristic.bits.length);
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
  return characteristic.kind === "command"
    ? describeType(characteristic)
    : characteristic.kind;
}

// The app decodes what the device reads out or pushes, and refuses what doesn't fit
function isDecodedByApps(characteristic: Characteristic) {
  return characteristic.access.includes("read") || isPushed(characteristic);
}

function compareNames(
  previousNames: string[],
  currentNames: string[],
  key: string,
  meaning: { unit: string; olderApps: string }
): SchemaChange[] {
  const isExtended = previousNames.every(
    (name, index) => currentNames[index] === name
  );
  if (!isExtended) {
    return [
      createBreakingChange(
        key,
        `${key}'s ${meaning.unit}s were removed or reordered, so a ${meaning.unit} means something different on each side`
      ),
    ];
  }
  const addedNames = currentNames.slice(previousNames.length);
  return addedNames.length > 0
    ? [
        createCompatibleChange(
          key,
          `${key} has new ${meaning.unit}s (${addedNames.join(", ")}); ${meaning.olderApps}`
        ),
      ]
    : [];
}

function compareNamedValues(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  if (previous.kind === "enum" && current.kind === "enum") {
    return compareNames(previous.values, current.values, current.key, {
      unit: "value",
      olderApps: "older apps read them as undefined",
    });
  }
  if (previous.kind === "flags" && current.kind === "flags") {
    return compareNames(previous.bits, current.bits, current.key, {
      unit: "bit",
      olderApps: "older apps ignore them",
    });
  }
  return [];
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

function compareRange(
  name: string,
  previous: LimitedNumber,
  current: LimitedNumber,
  isWritten: boolean
): SchemaChange[] {
  const previousRange = findRangeInUnit(previous);
  const currentRange = findRangeInUnit(current);
  if (
    currentRange.minimum === previousRange.minimum &&
    currentRange.maximum === previousRange.maximum
  ) {
    return [];
  }
  const isNarrowed =
    currentRange.minimum > previousRange.minimum ||
    currentRange.maximum < previousRange.maximum;
  const description = `${name} now allows ${currentRange.minimum} to ${currentRange.maximum} instead of ${previousRange.minimum} to ${previousRange.maximum}`;
  return [
    isNarrowed && isWritten
      ? createBreakingChange(
          name,
          `${description}, so older apps can write values this firmware refuses`
        )
      : createCompatibleChange(name, description),
  ];
}

function compareRanges(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  const isWritten = isWritable(current);
  if (
    (previous.kind === "number" && current.kind === "number") ||
    (previous.kind === "array" && current.kind === "array")
  ) {
    return compareRange(current.key, previous, current, isWritten);
  }
  if (previous.kind !== "struct" || current.kind !== "struct") {
    return [];
  }
  return current.fields.flatMap((field, index) => {
    const previousField = previous.fields[index];
    return field.kind === "number" && previousField.kind === "number"
      ? compareRange(
          `${current.key}.${field.name}`,
          previousField,
          field,
          isWritten
        )
      : [];
  });
}

function findLengths(characteristic: Characteristic): Lengths | undefined {
  switch (characteristic.kind) {
    case "text":
    case "series":
      return { minLength: 0, maxLength: characteristic.maxLength };
    case "array":
      return characteristic;
    default:
      return undefined;
  }
}

function describeLengths(characteristic: Characteristic, lengths: Lengths) {
  const unit = characteristic.kind === "text" ? "bytes" : "values";
  return lengths.minLength === 0
    ? `up to ${lengths.maxLength} ${unit}`
    : `${lengths.minLength} to ${lengths.maxLength} ${unit}`;
}

// Older apps refuse anything longer or shorter than they were built for, and send only what fitted then
function compareLengths(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  const previousLengths = findLengths(previous);
  const currentLengths = findLengths(current);
  if (
    !(previousLengths && currentLengths) ||
    (previousLengths.minLength === currentLengths.minLength &&
      previousLengths.maxLength === currentLengths.maxLength)
  ) {
    return [];
  }
  const { key } = current;
  const description = `${key} now takes ${describeLengths(current, currentLengths)} instead of ${describeLengths(previous, previousLengths)}`;
  const isWidened =
    currentLengths.maxLength > previousLengths.maxLength ||
    currentLengths.minLength < previousLengths.minLength;
  const isNarrowed =
    currentLengths.maxLength < previousLengths.maxLength ||
    currentLengths.minLength > previousLengths.minLength;
  if (isWidened && isDecodedByApps(current)) {
    return [
      createBreakingChange(
        key,
        `${description}, so older apps refuse what this firmware can send`
      ),
    ];
  }
  if (isNarrowed && isWritable(current)) {
    return [
      createBreakingChange(
        key,
        `${description}, so older apps can send what this firmware refuses`
      ),
    ];
  }
  return [createCompatibleChange(key, description)];
}

function compareIntervals(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  if (
    previous.kind !== "series" ||
    current.kind !== "series" ||
    previous.interval === current.interval
  ) {
    return [];
  }
  return [
    createBreakingChange(
      current.key,
      `${current.key} now samples every ${current.interval} ms instead of ${previous.interval} ms, so older apps place its samples at the wrong times`
    ),
  ];
}

function compareServiceNames(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  return previous.serviceName === current.serviceName
    ? []
    : [
        createBreakingChange(
          current.key,
          `${current.key} moved from the ${previous.serviceName} service to ${current.serviceName}, so older apps look for it in the wrong place`
        ),
      ];
}

// Generic apps pick one of several instances by what its ES Measurement says it measures
function compareMeasurements(
  previous: Characteristic,
  current: Characteristic
): SchemaChange[] {
  if (
    !previous.measurement ||
    JSON.stringify(previous.measurement) === JSON.stringify(current.measurement)
  ) {
    return [];
  }
  const currentMeasurement = current.measurement
    ? describeMeasurement(current.measurement)
    : "nothing";
  return [
    createBreakingChange(
      current.key,
      `${current.key} measured ${describeMeasurement(previous.measurement)} and now ${currentMeasurement}, so apps that pick it by its measurement read another value`
    ),
  ];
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
    ...compareServiceNames(previous, current),
    ...compareNamedValues(previous, current),
    ...compareAccess(previous, current),
    ...compareSecurity(previous, current),
    ...compareRanges(previous, current),
    ...compareLengths(previous, current),
    ...compareIntervals(previous, current),
    ...compareMeasurements(previous, current),
  ];
}

// The app finds a repeated SIG characteristic by its place among those with its UUID
function compareInstances(
  previous: DeviceSchema,
  current: DeviceSchema
): SchemaChange[] {
  const previousInstances = findInstances(previous.characteristics);
  const currentInstances = findInstances(current.characteristics);
  const previousByKey = new Map(
    previous.characteristics.map((characteristic) => [
      characteristic.key,
      characteristic,
    ])
  );
  return current.characteristics.flatMap((characteristic) => {
    const { key } = characteristic;
    const previousCharacteristic = previousByKey.get(key);
    const previousInstance = previousInstances.get(key);
    const currentInstance = currentInstances.get(key);
    const isSameAddress =
      previousCharacteristic?.uuid === characteristic.uuid &&
      previousCharacteristic.serviceName === characteristic.serviceName;
    if (!isSameAddress || previousInstance === currentInstance) {
      return [];
    }
    return [
      createBreakingChange(
        key,
        `${key} is now instance ${currentInstance} of its UUID instead of ${previousInstance}, so apps built for one firmware read another characteristic on the other`
      ),
    ];
  });
}

function compareServices(
  previous: DeviceSchema,
  current: DeviceSchema
): SchemaChange[] {
  const previousUuids = new Map(
    previous.services.map((service) => [service.name, service.uuid])
  );
  return current.services
    .filter((service) => {
      const previousUuid = previousUuids.get(service.name);
      return previousUuid !== undefined && previousUuid !== service.uuid;
    })
    .map((service) =>
      createBreakingChange(
        "service",
        `The ${service.title} service's UUID changed, so apps built for one firmware can't find the other`
      )
    );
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
    ...compareInstances(previous, current),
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
