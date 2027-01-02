import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { compileScript, parse } from 'vue/compiler-sfc';
import { computed, createSSRApp, reactive } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { supportsAutoAdvance } from './auto-advance.ts';
import { EepromLayout } from './eeprom.ts';
import * as v25 from './settings-v25.ts';
import Mcu from './mcu.ts';

const require = createRequire(import.meta.url);
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');

// Compile the actual Vue templates and Nuxt utilities without opening a serial port.
function load (file, globals = {}, overrides = {}) {
    let source = read(file);
    if (file.endsWith('.vue')) {
        const { descriptor } = parse(source, { filename: file });
        source = compileScript(descriptor, { id: file, inlineTemplate: true }).content;
    }
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    });
    const modules = {
        '~/src/settings-v25': v25,
        '~/src/auto-advance': { supportsAutoAdvance },
        './../src/eeprom': { EepromLayout },
        '~/src/mcu': { default: Mcu },
        '../mcu': { default: Mcu },
        '../flash': { default: { getInfo: response => response } },
        '../esc-identity': { ensureEscIdentity: async () => undefined },
        '~/src/communication/commands.queue': {},
        '~/src/communication/serial': {}
    };
    const exports = {};
    runInNewContext(outputText, {
        exports, computed, TextDecoder, Uint8Array,
        require: name => overrides[name] ?? modules[name] ?? require(name), ...globals
    });
    return exports;
}

const decode = load('../utils/buffer-to-settings.ts').default;
const encode = load('../utils/object-to-settings-array.ts').default;
function device (signature, minor = 4, enabled = 0, layout = 4) {
    const bytes = new Uint8Array(Mcu.LAYOUT_SIZE).fill(255);
    bytes.set([0, layout, 1, 2, minor]);
    bytes[47] = enabled;
    return { meta: { signature }, settings: decode(bytes, layout), settingsBuffer: bytes, settingsDirty: false };
}

async function render (selected, first = selected[0]) {
    const store = reactive({ count: selected.length, selectedEscInfo: selected, firstValidEscData: { data: first }, escData: [] });
    const globals = { useEscStore: () => store, useSerialStore: () => ({ hasSerial: true, isFourWay: true, mspData: {} }) };
    const app = createSSRApp(load('../pages/configurator.vue', globals).default);
    app.component('SettingFieldGroup', load('../components/SettingFieldGroup.vue', globals).default);
    app.component('UTabs', (_, { slots }) => slots.settings());
    const controls = {};
    app.component('UCheckbox', props => { controls[props.label] = props; });
    app.component('URadioGroup', props => {
        if (props.options[0]?.label === 'Disabled' && props.options.at(-1)?.label === 'High') {
            controls.demag = props;
        }
    });
    app.component('SettingField', props => { controls[props.field] = props; });
    for (const name of ['EscView', 'UTooltip', 'UIcon', 'RpmCalculator', 'ArduPilotGuide', 'UCard']) {
        app.component(name, () => null);
    }
    await renderToString(app);
    return controls;
}

test('Regulo 2.4.x uses layout 4, stock AM32 keeps its 2.16 threshold', async () => {
    for (const signature of [0x1F06, 0x3506, 0x0506]) {
        assert.ok(supportsAutoAdvance(device(signature)));
        assert.ok(!supportsAutoAdvance(device(signature, 4, 0, 3)));
        assert.ok(!supportsAutoAdvance(device(signature, 3)));
    }
    for (const minor of [4, 15, 16, 20]) {
        const controls = await render([device(0x1234, minor)]);
        assert.equal(Boolean(controls['Auto timing advance']), minor >= 16);
    }
});

test('Auto advance stays available for future Regulo versions in a mixed selection', async () => {
    const group = [device(0x1F06, 6), device(0x3506, 15), device(0x0506, 0)];
    group[2].settings.MAIN_REVISION = 3;
    group[2].settingsBuffer[3] = 3;
    const controls = await render(group);
    controls['Auto timing advance']['onUpdate:modelValue'](true);
    for (const esc of group) {
        const expected = esc.settingsBuffer.slice();
        expected[47] = 1;
        assert.deepEqual(encode(esc.settings, 4), expected);
    }
    assert.equal((await render([...group, device(0x1F06, 3)]))['Auto timing advance'], undefined);
    assert.ok(!supportsAutoAdvance(device(0x3506, 255)));
});

test('selection controls visibility, mixed values, manual timing and EEPROM byte 47', async () => {
    const first = device(0x1234, 4);
    const group = [device(0x1F06), device(0x3506, 4, 1)];
    assert.equal((await render([...group, first]))['Auto timing advance'], undefined);
    let controls = await render(group, first);
    assert.equal(controls['Auto timing advance'].indeterminate, true);
    assert.equal(controls.TIMING_ADVANCE.disabled, true);
    for (const enabled of [true, false]) {
        controls['Auto timing advance']['onUpdate:modelValue'](enabled);
        for (const esc of group) {
            assert.equal(esc.settingsDirty, true);
            const expected = esc.settingsBuffer.slice();
            expected[47] = Number(enabled);
            const bytes = encode(esc.settings, 4);
            assert.deepEqual(bytes, expected);
            assert.equal(decode(bytes, 4).AUTO_ADVANCE, Number(enabled));
        }
        controls = await render(group, first);
        assert.equal(controls['Auto timing advance']['model-value'], enabled);
        assert.equal(controls.TIMING_ADVANCE.disabled, enabled);
        assert.equal(first.settingsDirty, false);
    }
});

test('Auto timing and Demag can be changed independently and saved together', async () => {
    const esc = device(0x1F06);
    esc.settings.DEMAG_COMPENSATION = 0;
    for (const level of [1, 2, 0]) {
        const controls = await render([esc]);
        controls['Auto timing advance']['onUpdate:modelValue'](true);
        controls.demag['onUpdate:modelValue'](level);
        const saved = encode(esc.settings, 4);
        assert.equal(saved[47], 1);
        assert.equal(saved[49], level);
        esc.settings = decode(saved, 4);
        const restored = await render([esc]);
        assert.equal(restored['Auto timing advance']['model-value'], true);
        assert.equal(restored.demag.modelValue, level);
        restored['Auto timing advance']['onUpdate:modelValue'](false);
        assert.equal(encode(esc.settings, 4)[49], level);
    }
});

test('4-way save sends the new flag to the selected ESC and requests readback', async () => {
    const { FourWay } = load('./communication/four_way.ts', {
        objectToSettingsArray: encode,
        compare: (a, b) => a.every((byte, i) => byte === b[i])
    });
    const esc = device(0x1F06);
    const controls = await render([esc]);
    controls['Auto timing advance']['onUpdate:modelValue'](true);
    const link = new FourWay(() => {}, assert.fail, assert.fail);
    let written;
    let verified = false;
    link.sendWithPromise = async (command, slots) => {
        assert.equal(command, 0x37);
        assert.deepEqual([...slots], [2]);
        return esc;
    };
    link.write = async (address, bytes) => {
        assert.equal(address, 0xF000);
        written = bytes.slice();
    };
    link.readChunked = async (address, length) => {
        assert.equal(address, 0xF000);
        assert.equal(length, written.length);
        verified = true;
        return written.slice();
    };
    const saved = await link.writeSettings(2, esc);
    assert.ok(verified);
    assert.equal(written[47], 1);
    assert.deepEqual(saved, written);
});

function image (minor) {
    const bytes = Uint8Array.from({ length: 192 }, (_, i) => (i * 19 + 13) % 256);
    bytes.set([1, 4, 20, 2, minor]);
    bytes[14] = 1;
    bytes[19] = 1;
    bytes[27] = 14;
    bytes[40] = 10;
    bytes[45] = 2;
    bytes[48] = 100;
    bytes[49] = 0;
    return bytes;
}

test('2.4.1 and 2.5.0: actual Vue controls, independent bytes 14 and 49, unchanged calibration, tune, CAN and tail', async () => {
    for (const minor of [4, 5]) {
        const bytes = image(minor);
        const esc = device(0x1F06, minor);
        esc.settings = decode(bytes, 4);
        const controls = await render([esc]);
        assert.deepEqual(controls.demag.options.map(v => v.label).join(), minor === 4 ? 'Disabled,Low,High' : 'Disabled,Coast Only,Low,Medium,High');
        assert.ok(controls['Auto timing advance']);
        assert.deepEqual(encode(esc.settings, 4), bytes);
        for (const { value } of controls.demag.options) {
            controls.demag['onUpdate:modelValue'](value);
            const expected = bytes.slice();
            expected[49] = value;
            assert.deepEqual(encode(esc.settings, 4), expected);
            controls['Drive by RPM']['onUpdate:modelValue'](false);
            expected[14] = 0;
            assert.deepEqual(encode(esc.settings, 4), expected);
            controls['Drive by RPM']['onUpdate:modelValue'](true);
        }
        for (const [key, min, max] of [['MOTOR_POLES', 2, 254], ['SINE_MODE_RANGE', 5, 25], ['SINE_MODE_POWER', 1, 10], ['MAXIMUM_DUTY_CYCLE', 1, 100]]) {
            assert.equal(controls[key].min, min);
            assert.equal(controls[key].max, max);
        }
        assert.equal(controls.MOTOR_POLES.step, 2);
    }
    assert.equal((await render([device(0x1F06, 4), device(0x3506, 5)])).demag, undefined);
});

test('BIN migration only on import, old target needs a manual selection, no repeated migration', () => {
    const target = image(5);
    for (const [level, migrated] of [[0, 0], [1, 2], [2, 4], [3, 0], [255, 0]]) {
        const file = image(4).slice(0, 184);
        file[49] = level;
        file[2] = 99;
        file[39] = 55;
        file[50] = 2;
        file[183] = 3;
        const result = v25.importConfigBytes(file, target);
        const expected = target.slice();
        expected[49] = migrated;
        expected[50] = 2;
        expected[183] = 3;
        assert.deepEqual(result, expected);
        assert.deepEqual(v25.importConfigBytes(result.slice(0, 184), target), expected);
        assert.equal(file[49], level);
    }
    for (let level = 0; level <= 4; level++) {
        const file = image(5);
        file[49] = level;
        assert.deepEqual(v25.importConfigBytes(file, target), file);
        assert.throws(() => v25.importConfigBytes(file, image(4)), /Demag/);
        assert.equal(v25.importConfigBytes(file, image(4), 1)[49], 1);
    }
    assert.deepEqual(target, image(5));
    assert.throws(() => v25.importConfigBytes(target.slice(0, 183), target));
});

test('pole pairs, EEPROM byte 27, import and export', () => {
    for (const poles of [2, 14, 42, 46, 60, 100, 254]) {
        const bytes = image(5);
        const settings = decode(bytes, 4);
        settings.MOTOR_POLES = poles;
        const file = encode(settings, 4).slice(0, v25.BIN_SIZE);
        assert.equal(file.length, 184);
        bytes[27] = poles;
        assert.deepEqual(v25.importConfigBytes(file, image(5)), bytes);
        assert.equal(127000 / v25.polePairs(poles), 254000 / poles);
    }
    for (const poles of [0, 1, 13, 253, 255]) {
        const file = image(5);
        file[27] = poles;
        assert.throws(() => v25.importConfigBytes(file, image(5)), /Motor poles/);
    }
});

test('4-way simulated 2.4.1 and 2.5.0 reads are passive, verified writes change one byte', async () => {
    const { FourWay } = load('./communication/four_way.ts', {
        bufferToSettings: decode, objectToSettingsArray: encode,
        compare: (a, b) => a.every((v, i) => v === b[i])
    });
    for (const minor of [4, 5]) {
        const link = new FourWay(() => {}, () => {}, assert.fail);
        const esc = device(0x1F06, minor);
        esc.meta.am32 = {};
        esc.bootloader = { input: 0 };
        let memory = image(minor);
        memory[2] = 255;
        let writes = 0;
        link.initFlash = link.sendWithPromise = async () => esc;
        link.readAddress = async () => ({ params: new Uint8Array(32) });
        link.readChunked = async (_, size) => memory.slice(0, size);
        link.write = async (_, data) => { writes++; memory = data.slice(); };
        const result = await link.getInfo(0);
        assert.equal(writes, 0);
        const expected = memory.slice();
        result.settings.DEMAG_COMPENSATION = expected[49] = minor === 5 ? 4 : 2;
        await link.writeSettings(0, result);
        assert.equal(writes, 1);
        assert.deepEqual(memory, expected);
    }
});

test('Regulo 2.5.0: Auto timing advance toggles only byte 47 on all three MCUs', async () => {
    for (const signature of [0x1F06, 0x3506, 0x0506]) {
        const esc = device(signature, 5);
        const bytes = image(5);
        bytes[47] = 0;
        bytes[49] = 4;
        esc.settings = decode(bytes, 4);
        for (const enabled of [true, false]) {
            const controls = await render([esc]);
            controls['Auto timing advance']['onUpdate:modelValue'](enabled);
            const saved = encode(esc.settings, 4);
            bytes[47] = Number(enabled);
            assert.deepEqual(saved, bytes);
            esc.settings = decode(saved, 4);
            const restored = await render([esc]);
            assert.equal(restored['Auto timing advance']['model-value'], enabled);
            assert.equal(restored.TIMING_ADVANCE.disabled, enabled);
        }
    }
});
test('4-in-1 locks byte 44 on read and import, single ESCs stay editable', async () => {
    for (const board of ['GDG08A12SMV1', 'GDN08A12SMV1', 'GDS08A12SM', 'GDS08A12SMV1']) {
        const esc = device(0x3506, 5);
        esc.meta.am32 = { fileName: board };
        const bytes = image(5);
        bytes[44] = 50;
        esc.settingsBuffer = bytes;
        esc.settings = decode(bytes, 4);
        v25.enforceCurrentLimit(esc);
        assert.equal(esc.settingsDirty, true);
        assert.equal(bytes[44], 50);
        const controls = await render([esc]);
        assert.equal(controls.CURRENT_LIMIT, undefined);
        esc.settings = decode(v25.importConfigBytes(bytes.slice(0, 184), bytes), 4);
        v25.enforceCurrentLimit(esc);
        const expected = bytes.slice();
        expected[44] = 0;
        assert.deepEqual(encode(esc.settings, 4), expected);
        const single = device(0x3506, 5);
        single.meta.am32 = { fileName: board.replace('SM', 'SS') };
        single.settings.CURRENT_LIMIT = 42;
        v25.enforceCurrentLimit(single);
        assert.equal(single.settings.CURRENT_LIMIT, 42);
        assert.ok((await render([single])).CURRENT_LIMIT);
        assert.equal((await render([single, esc])).CURRENT_LIMIT, undefined);
    }
});

test('Only INAV sets ARM BLB before InitFlash on each read and stops on missing ACK', async () => {
    const { FourWay } = load('./communication/four_way.ts', { bufferToSettings: decode });
    const commands = [];
    const link = new FourWay(() => {}, () => {}, () => {});
    link.sendWithPromise = async (command, params, address) => {
        commands.push([command, ...params, address]);
        if (command === 0x3F) return { ack: 0 };
        const esc = device(0x3506, 5);
        esc.meta.am32 = {};
        esc.bootloader = { input: 0 };
        return esc;
    };
    link.readAddress = async () => ({ params: new Uint8Array(32) });
    link.readChunked = async () => image(5);
    for (const type of ['bf', 'ardu', null, 'inav', 'inav', 'bf']) {
        for (const slot of [0, 1]) {
            commands.length = 0;
            await link.getInfo(slot, 2, type);
            const init = [0x37, slot, 0];
            assert.deepEqual(commands, type === 'inav' ? [[0x3F, 4, 0], init] : [init]);
        }
    }
    for (const response of [null, { ack: 9 }, new Error('timeout')]) {
        commands.length = 0;
        link.sendWithPromise = async cmd => {
            commands.push(cmd);
            if (response instanceof Error) throw response;
            return response;
        };
        await assert.rejects(link.getInfo(0, 2, 'inav'));
        assert.deepEqual(commands, [0x3F]);
    }
});

test('4-way flashing preserves CH32 No polling start and defaults erased bytes to off', async () => {
    const { FourWay } = load('./communication/four_way.ts', { useEscStore: () => ({}) }, {
        '../flash': load('./flash.ts')
    });
    for (const [signature, file, before, after] of [
        [0x1F06, 'wch', 0, 0],
        [0x1F06, 'wch', 1, 1],
        [0x1F06, 'wch', 255, 0],
        [0x3506, 'vk035', 0, 1]
    ]) {
        const link = new FourWay(() => {}, assert.fail, assert.fail);
        const original = Uint8Array.from({ length: Mcu.LAYOUT_SIZE }, (_, i) => i);
        original[0] = before;
        const writes = [];
        link.initFlash = async () => ({ params: [signature & 255, signature >> 8, 0, 4] });
        link.readChunked = async () => original.slice();
        link.write = async (address, bytes) => writes.push([address, bytes.slice()]);
        await link.writeHex(0, read(`../public/firmware/2.5.1/esc-firmware-${file}.hex`), 200);
        assert.equal(writes[1][0], 0x1000);
        const expected = original.slice();
        expected[0] = after;
        assert.deepEqual(writes.at(-1), [0xF000, expected]);
    }
});
