import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { computed, reactive, ref, watch } from 'vue';
import { availableFirmwareReleases, firmwareAssetForTargets, selectAvailableRelease } from './firmware-selection.ts';

const index = JSON.parse(readFileSync(new URL('../public/firmware/index.json', import.meta.url), 'utf8'));

test('bundled releases show only matching HEX images, newest first for each MCU', () => {
    const ch32 = availableFirmwareReleases(index.releases, [0x1F06]);
    assert.equal(ch32[0].name, '2.4.0');
    assert.ok(!ch32.some(release => release.name === '2.4.1'));
    assert.ok(ch32.every(release => release.files.some(file => file.name === 'esc-firmware-wch.hex')));
    assert.equal(availableFirmwareReleases(index.releases, [0x3506])[0].name, '2.4.1');
    assert.equal(availableFirmwareReleases(index.releases, [0x0506])[0].name, '2.4.0');
    assert.deepEqual(availableFirmwareReleases(index.releases, [0xFFFF]), []);
    assert.deepEqual(availableFirmwareReleases(index.releases, []), []);
});

test('legacy VK035 filename is supported; BIN-only and different-MCU releases are excluded', () => {
    const fixtures = [
        { name: '2.4.0 soft', files: [{ name: 'esc-firmware-wch.hex' }] },
        { name: '2.4.0', files: [{ name: 'esc-firmware-wch.hex' }] },
        { name: '2.5.0', files: [{ name: 'esc-firmware-wch.bin' }] },
        { name: '2.10.0', files: [{ name: 'esc-firmware-wch.hex' }] },
        { name: '2.1.0', files: [{ name: 'esc-firmware-niiet.hex' }] }
    ];
    assert.deepEqual(availableFirmwareReleases(fixtures, [0x1F06]).map(r => r.name), ['2.10.0', '2.4.0', '2.4.0 soft']);
    assert.equal(firmwareAssetForTargets(fixtures[4].files, [0x3506]), 'esc-firmware-niiet.hex');
    assert.equal(firmwareAssetForTargets(fixtures[4].files, [0x1F06]), '');
    assert.equal(firmwareAssetForTargets(fixtures[0].files, [0x1F06, 0x3506]), '');
    assert.equal(selectAvailableRelease(['2.4.0', '2.3.1'], '2.3.1'), '2.3.1');
});

test('actual modal reactively resets an incompatible version and follows selected ESC slots', () => {
    const require = createRequire(import.meta.url);
    const ts = require('typescript');
    const component = readFileSync(new URL('../components/SerialDevice.vue', import.meta.url), 'utf8');
    const selection = component.slice(component.indexOf('const firmwareTargetSignatures ='), component.indexOf('const releaseNotes ='));
    const watcher = component.slice(component.indexOf('watch(releasesOptions,'), component.indexOf('const toggleSavingOrApplyingSelectedEsc ='));
    const source = ts.transpileModule(selection + '\n' + watcher + '\nglobalThis.selection = { releasesOptions, selectedAsset };', {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText;
    const serialStore = reactive({ isDirectConnect: false });
    const escStore = reactive({ escData: [], get firstValidEscData() { return this.escData.find(esc => !esc.isError && esc.data); } });
    const slots = ref([]); const selectedRelease = ref('2.4.1');
    const context = { computed, watch, serialStore, escStore, savingOrApplyingSelectedEscs: slots, selectedRelease,
        releases: ref([{ children: index.releases }]), availableFirmwareReleases, firmwareAssetForTargets, selectAvailableRelease };
    runInNewContext(source, context);
    const { releasesOptions, selectedAsset } = context.selection;
    assert.equal(selectedRelease.value, '');
    escStore.escData = [
        { data: { meta: { signature: 0x1F06 } }, isError: false },
        { data: { meta: { signature: 0x3506 } }, isError: false }
    ];
    slots.value = [1];
    assert.equal(releasesOptions.value[0], '2.4.0');
    assert.equal(selectedRelease.value, '2.4.0');
    assert.equal(selectedAsset.value, 'esc-firmware-wch.hex');
    slots.value = [2];
    assert.equal(releasesOptions.value[0], '2.4.1');
    selectedRelease.value = '2.4.1';
    assert.equal(selectedAsset.value, 'esc-firmware-vk035.hex');
    slots.value = [1];
    assert.equal(selectedRelease.value, '2.4.0');
    assert.equal(selectedAsset.value, 'esc-firmware-wch.hex');
    slots.value = [1, 2];
    assert.equal(releasesOptions.value.length, 0);
    assert.equal(selectedRelease.value, '');
    assert.equal(selectedAsset.value, '');
    serialStore.isDirectConnect = true;
    assert.equal(releasesOptions.value[0], '2.4.0');
    assert.equal(selectedAsset.value, 'esc-firmware-wch.hex');
});
