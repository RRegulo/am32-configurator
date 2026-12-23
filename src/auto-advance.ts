import type { McuInfo } from './mcu';

export function supportsAutoAdvance (esc: McuInfo): boolean {
    const { MAIN_REVISION: major, SUB_REVISION: minor, LAYOUT_REVISION: layout } = esc.settings;
    if (typeof major !== 'number' || typeof minor !== 'number' || major === 255 || minor === 255) {
        return false;
    }
    // Regulo supports byte 47 from 2.4 onward. Stock AM32 introduced it in 2.16.
    const regulo = layout === 4 && [0x1F06, 0x3506, 0x0506].includes(esc.meta.signature);
    return major > 2 || (major === 2 && minor >= (regulo ? 4 : 16));
}
