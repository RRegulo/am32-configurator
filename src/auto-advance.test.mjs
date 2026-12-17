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
import Mcu from './mcu.ts';

const require = createRequire(import.meta.url);
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');

// Compile the actual Vue templates and Nuxt utilities without opening a serial port.
function load (file, globals = {}) {
    let source = read(file);
    if (file.endsWith('.vue')) {
        const { descriptor } = parse(source, { filename: file });
        source = compileScript(descriptor, { id: file, inlineTemplate: true }).content;
    }
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    });
    const modules = {
        '~/src/auto-advance': { supportsAutoAdvance },
        './../src/eeprom': { EepromLayout },
        '~/src/mcu': { default: Mcu },
        '../mcu': { default: Mcu },
        '../flash': { default: { getInfo: response => response } },
        '../esc-identity': {},
        '~/src/communication/commands.queue': {},
        '~/src/communication/serial': {}
    };
    const exports = {};
    runInNewContext(outputText, {
        exports, computed, TextDecoder, Uint8Array,
        require: name => modules[name] ?? require(name), ...globals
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
        if (props.options.map(option => option.label).join() === 'Off,Low,High') {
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
