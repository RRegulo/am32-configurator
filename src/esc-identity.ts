// Dedicated final 1 KiB page: not EEPROM (F000) or oscillator calibration (F800).
export const ESC_ID_ADDRESS = 0xFC00;
export const ESC_ID_PAGE_SIZE = 1024;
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
    const page = await read(ESC_ID_ADDRESS, ESC_ID_PAGE_SIZE);
    if (!page || page.length !== ESC_ID_PAGE_SIZE) throw new Error('ESC ID: incomplete page read; no write performed');
    const existing = decodeIdentity(page);
    if (existing) return existing;
    if (!page.every(v => v === 0xFF)) throw new Error('ESC ID: reserved page is not empty or CRC is invalid; no write performed');
    if (!createIfMissing) return undefined;
    const record = encodeIdentity(crypto.getRandomValues(new Uint8Array(6)));
    const id = decodeIdentity(record)!;
    await write(ESC_ID_ADDRESS, record);
    const readback = await read(ESC_ID_ADDRESS, record.length);
    if (!readback || readback.length !== record.length ||
        !record.every((byte, i) => byte === readback[i]) || decodeIdentity(readback) !== id) {
        throw new Error('ESC ID: write verification failed');
    }
    return id;
}
