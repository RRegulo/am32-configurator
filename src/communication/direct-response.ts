// CMD_READ_FLASH returns data, CRC16/Modbus (initial value 0), then ACK.
// The UART adapter echo is removed by Direct.writeCommand before this step.
export function decodeFlashRead(response: Uint8Array | undefined, size: number): Uint8Array {
    if (!response || response.length !== size + 3) {
        throw new Error(`Flash read: expected ${size + 3} response bytes, received ${response?.length ?? 0}`);
    }
    if (response[size + 2] !== 0x30) throw new Error(`Flash read: bootloader ACK 0x${response[size + 2].toString(16)}`);
    let crc = 0;
    for (const byte of response.subarray(0, size)) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xA001 : 0);
    }
    if (crc !== (response[size] | (response[size + 1] << 8))) throw new Error('Flash read: CRC mismatch');
    return response.slice(0, size);
}
