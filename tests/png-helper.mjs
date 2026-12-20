import { deflateSync } from 'node:zlib';
const signature = Buffer.from([137,80,78,71,13,10,26,10]);
function chunk(type, bytes = Buffer.alloc(0)) {
    const name = Buffer.from(type), content = Buffer.concat([name, bytes]);
    let crc = 0xffffffff;
    for (const byte of content) {
        crc ^= byte;
        for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const head = Buffer.alloc(4), tail = Buffer.alloc(4);
    head.writeUInt32BE(bytes.length);
    tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([head, content, tail]);
}
export function png({ width = 512, height = 512, color = [195,70,105,255], invalid = false } = {}) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
    header[8] = 8; header[9] = 6;
    const rowLength = 1 + width * 4;
    const data = Buffer.alloc(rowLength * height);
    for (let y = 0; y < height; y++) {
        if (invalid) data[y * rowLength] = 7;
        for (let x = 0; x < width; x++) {
            Buffer.from(color).copy(data, y * rowLength + 1 + x * 4);
        }
    }
    return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(data)), chunk('IEND')]);
}
export const dataUrl = (options) => 'data:image/png;base64,' + png(options).toString('base64');
