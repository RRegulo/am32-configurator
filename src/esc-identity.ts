// Dedicated final 1 KiB page: not EEPROM (F000) or oscillator calibration (F800).
export const ESC_ID_ADDRESS = 0xFC00;
export const ESC_ID_PAGE_SIZE = 1024;
// CH32 fast erase/program operates on 256 bytes; VK035 erases 1024 bytes.
export const escIdentityPageSize = (signature: number) => signature === 0x1F06 ? 256 : ESC_ID_PAGE_SIZE;
const COMMIT = [0xA5, 0x5A, 0xC3, 0x3C];

export function crc32(bytes: Uint8Array): number {
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

// New IDs are 64 bits: ASCII GD followed by six random bytes.
// IDs are created only when explicitly requested by the default-config workflow.
export function decodeIdentity(bytes: Uint8Array): string | null {
    if (bytes.length < 16 || bytes[0] !== 0x47 || bytes[1] !== 0x44 || bytes[2] !== 0x49 ||
        bytes[4] !== 0x47 || bytes[5] !== 0x44) return null;
    const version = bytes[3];
    const end = version === 1 ? 8 : version === 2 ? 12 : 0;
    if (!end || bytes.length < end + 8 || !COMMIT.every((v, i) => bytes[end + 4 + i] === v)) return null;
    const stored = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(end, true);
    if (crc32(bytes.subarray(0, end)) !== stored) return null;
    return 'GD' + Array.from(bytes.subarray(6, end), v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function encodeIdentity(random: Uint8Array): Uint8Array {
    if (random.length !== 6) throw new Error('ESC ID requires six random bytes');
    // 24 bytes fits three VK035 8-byte program units. Last four bytes stay erased.
    const bytes = new Uint8Array(24).fill(0xFF);
    bytes.set([0x47, 0x44, 0x49, 0x02]); bytes.set([0x47, 0x44], 4); bytes.set(random, 6);
    new DataView(bytes.buffer).setUint32(12, crc32(bytes.subarray(0, 12)), true);
    bytes.set(COMMIT, 16);
    return bytes;
}

export async function ensureEscIdentity(
    signature: number,
    read: (address: number, size: number) => Promise<Uint8Array | undefined | null>,
    write: (address: number, bytes: Uint8Array) => Promise<unknown>,
    createIfMissing = false
): Promise<string | undefined> {
    if (signature !== 0x1F06 && signature !== 0x3506) return undefined;
    const pageSize = escIdentityPageSize(signature);
    const location = signature === 0x1F06 ? 'CH32 0x0800FC00' : 'VK035 0x0000FC00';
    const readAt = async (size: number) => {
        try { return await read(ESC_ID_ADDRESS, size); }
        catch (error) { throw new Error(`ESC ID: ${location}, read ${size} bytes failed: ${error instanceof Error ? error.message : String(error)}`); }
    };
    const page = await readAt(pageSize);
    if (!page || page.length !== pageSize) throw new Error(`ESC ID: incomplete page read at ${location}: expected ${pageSize}, received ${page?.length ?? 0}; no write performed`);
    const existing = decodeIdentity(page);
    if (existing) return existing;
    if (!createIfMissing) return undefined;
    // This erase page is reserved exclusively for identity. Default config may
    // replace any invalid record/padding; ordinary reads never modify flash.
    const record = encodeIdentity(crypto.getRandomValues(new Uint8Array(6)));
    const id = decodeIdentity(record)!;
    try { await write(ESC_ID_ADDRESS, record); }
    catch (error) { throw new Error(`ESC ID: ${location}, write ${record.length} bytes failed: ${error instanceof Error ? error.message : String(error)}`); }
    const readback = await readAt(record.length);
    if (!readback || readback.length !== record.length ||
        !record.every((byte, i) => byte === readback[i]) || decodeIdentity(readback) !== id) {
        const mismatch = readback ? record.findIndex((byte, i) => byte !== readback[i]) : -1;
        throw new Error(`ESC ID: write verification failed at ${location}; received ${readback?.length ?? 0}/${record.length} bytes` +
            (mismatch >= 0 ? `; offset 0x${mismatch.toString(16)} expected 0x${record[mismatch].toString(16)}, received ${readback?.[mismatch] === undefined ? 'missing' : '0x' + readback[mismatch].toString(16)}` : ''));
    }
    return id;
}
