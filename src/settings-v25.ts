import type { McuSettings } from './eeprom';
import type { McuInfo } from './mcu';

// Bootloader descriptor: GD + MCU + current + cells + S/M + optional revision.
export function isMultirotor (esc: McuInfo) {
    return /^GD[A-Z]\d{2}A\d{2}SM/i.test(esc.meta.am32?.fileName?.trim() ?? '');
}

export function enforceCurrentLimit (esc: McuInfo) {
    if (isMultirotor(esc) && esc.settings.CURRENT_LIMIT !== 0) {
        esc.settings.CURRENT_LIMIT = 0;
        // Never queue a blank device for a write on an unrelated Save.
        if (esc.settings.LAYOUT_REVISION === 4) esc.settingsDirty = true;
    }
}

export const BIN_SIZE = 184;

export function usesNewDemag (major: number, minor: number) {
    return major > 0 && major < 255 && minor >= 0 && minor < 255 &&
        (major > 2 || (major === 2 && minor >= 5));
}

export function newDemagSettings (settings: McuSettings) {
    return usesNewDemag(Number(settings.MAIN_REVISION), Number(settings.SUB_REVISION));
}

export function validMotorPoles (n: number) {
    return Number.isInteger(n) && n >= 2 && n <= 254 && n % 2 === 0;
}

export function polePairs (poles = 14) {
    return validMotorPoles(poles) ? poles / 2 : 7;
}

export const legacyLevels = ['Disabled', 'Low', 'High'];
export const newLevels = ['Disabled', 'Coast Only', 'Low', 'Medium', 'High'];

// Only a file import translates byte 49. Device reads belong to the firmware.
export function importConfigBytes (file: Uint8Array, target: Uint8Array, manual?: number) {
    if (![BIN_SIZE, 192].includes(file.length) || target.length !== 192) {
        throw new Error('Ожидается BIN на 184 или 192 байта и полное чтение EEPROM.');
    }
    if (!file[1] || file[1] > 4 || file[1] !== target[1] ||
        [file, target].some(b => !b[3] || b[3] === 255 || b[4] === 255)) {
        throw new Error('Несовместимая структура EEPROM или неизвестная версия прошивки.');
    }
    if (!validMotorPoles(file[27])) {
        throw new Error('Motor poles должен быть чётным числом от 2 до 254.');
    }
    const result = target.slice();
    result.set(file.subarray(0, BIN_SIZE));
    result.set(target.subarray(1, 5), 1);
    result[39] = target[39]; // Calibration belongs to this ESC.
    const fromNew = usesNewDemag(file[3], file[4]);
    const toNew = usesNewDemag(target[3], target[4]);
    if (toNew && !fromNew) {
        // settings_v25.h only recognizes the 2.4 layout.
        result[49] = file[1] === 4 && file[3] === 2 && file[4] === 4 && file[49] <= 2 ? file[49] * 2 : 0;
    } else if (fromNew && !toNew) {
        if (manual === undefined || ![0, 1, 2].includes(manual)) {
            throw new Error('Выберите Demag compensation вручную.');
        }
        result[49] = manual;
    } else if (toNew && file[49] > 4) {
        result[49] = 0;
    }
    return result;
}
