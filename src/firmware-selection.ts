export const ESC_FIRMWARE_HEX: Record<number, readonly string[]> = {
    0x1F06: ['esc-firmware-wch.hex'],
    // Keep the legacy VK035 filename for older releases.
    0x3506: ['esc-firmware-vk035.hex', 'esc-firmware-niiet.hex'],
    0x0506: ['esc-firmware-vg5t.hex']
};

export function firmwareAssetForTargets(files: readonly { name: string }[], signatures: readonly number[]): string {
    if (!signatures.length) return '';
    return (ESC_FIRMWARE_HEX[signatures[0]] ?? []).find(name =>
        files.some(file => file.name === name) &&
        signatures.every(signature => ESC_FIRMWARE_HEX[signature]?.includes(name))
    ) ?? '';
}

export function compareReleaseNames(a: string, b: string): number {
    const parse = (name: string) => {
        const match = name.match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(.*)$/i);
        return match
            ? { v: [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)], suffix: match[4].trim() }
            : { v: [-1, -1, -1], suffix: name };
    };
    const ra = parse(a); const rb = parse(b);
    for (let i = 0; i < 3; i++) if (ra.v[i] !== rb.v[i]) return rb.v[i] - ra.v[i];
    if (ra.suffix === rb.suffix) return 0;
    if (!ra.suffix) return -1;
    if (!rb.suffix) return 1;
    return ra.suffix.localeCompare(rb.suffix);
}

export function availableFirmwareReleases<T extends { name: string; files: readonly { name: string }[] }>(
    releases: readonly T[], signatures: readonly number[]
): T[] {
    return releases.filter(release => firmwareAssetForTargets(release.files, signatures))
        .sort((a, b) => compareReleaseNames(a.name, b.name));
}

export function selectAvailableRelease(available: readonly string[], current: string): string {
    return available.includes(current) ? current : available[0] ?? '';
}
