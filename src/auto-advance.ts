import type { McuInfo } from './mcu';

export function supportsAutoAdvance (esc: McuInfo): boolean {
    const { MAIN_REVISION: major, SUB_REVISION: minor, LAYOUT_REVISION: layout } = esc.settings;
    if (typeof major !== 'number' || typeof minor !== 'number' || major === 255 || minor === 255) {
        return false;
    }
    // Regulo 2.4.x and 2.5.x store only major/minor in EEPROM. Stock AM32
    // uses a different version sequence and gained this setting in 2.16.
    if (major === 2 && (minor === 4 || minor === 5) && layout === 4) {
        return [0x1F06, 0x3506, 0x0506].includes(esc.meta.signature);
    }
    return major > 2 || (major === 2 && minor >= 16);
}
