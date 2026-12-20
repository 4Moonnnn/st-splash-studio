// Shared structural validation for animated GIF input (browser and server).
// No decompression or re-encoding; the frame stream remains byte-for-byte intact.
export const MAX_GIF_BYTES = 3 * 1024 * 1024;
export const MAX_GIF_PIXELS = 2_000_000;
export const MAX_GIF_FRAMES = 300;
export const MAX_GIF_DECODED_PIXELS = 120_000_000;
export function isGif(bytes) {
    return bytes.length >= 6 && bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70 &&
        bytes[3] === 56 && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97;
}
export function inspectGif(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_GIF_BYTES || bytes.length < 14 || !isGif(bytes)) {
        throw new Error('GIF 格式无效或文件超过 3 MiB。');
    }
    const invalid = () => { throw new Error('GIF 数据不完整或格式损坏。'); };
    const u16 = i => bytes[i] | (bytes[i + 1] << 8);
    const width = u16(6), height = u16(8), pixels = width * height;
    if (!width || !height || width > 2048 || height > 2048 || pixels > MAX_GIF_PIXELS)
        throw new Error('GIF 分辨率超过限制（最长边 2048 像素，总像素不超过 200 万）。');
    const colorTableLength = packed => packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0;
    let i = 13 + colorTableLength(bytes[10]), frames = 0;
    function subblocks(requireData = false) {
        let total = 0;
        while (i < bytes.length) {
            const n = bytes[i++];
            if (!n) {
                if (requireData && !total) invalid();
                return;
            }
            if (i + n > bytes.length) invalid();
            total += n; i += n;
        }
        invalid();
    }
    while (i < bytes.length) {
        const block = bytes[i++];
        if (block === 0x3b) {
            if (!frames || i !== bytes.length) invalid();
            return { width, height, frames };
        }
        if (block === 0x21) {
            if (i >= bytes.length) invalid();
            i++; // extension label
            subblocks();
            continue;
        }
        if (block !== 0x2c || i + 9 > bytes.length) invalid();
        const left = u16(i), top = u16(i+2), w = u16(i+4), h = u16(i+6);
        if (!w || !h || left + w > width || top + h > height) invalid();
        i += 9 + colorTableLength(bytes[i+8]);
        if (i >= bytes.length || bytes[i] < 2 || bytes[i] > 8) invalid();
        i++;
        subblocks(true);
        frames++;
        if (frames > MAX_GIF_FRAMES || frames * pixels > MAX_GIF_DECODED_PIXELS) {
            throw new Error('GIF 帧数或解码体积超过限制，请缩小尺寸或减少帧数。');
        }
    }
    invalid();
}
