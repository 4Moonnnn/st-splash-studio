// Coordinates are normalized to a 512×512 transparent output.
export const OUTPUT = 512;
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export function makeFrame(width, height, mode = 'contain') {
    const ratio = mode === 'cover' ? Math.max(OUTPUT / width, OUTPUT / height) : Math.min(OUTPUT / width, OUTPUT / height);
    return { mode, ratio, zoom: 1, x: 0, y: 0, width, height };
}
export function bounds(frame) {
    const w = frame.width * frame.ratio * frame.zoom;
    const h = frame.height * frame.ratio * frame.zoom;
    // Allow transparent margins while ensuring a small portion remains visible.
    return { maxX: (OUTPUT + w) / 2 - 16, maxY: (OUTPUT + h) / 2 - 16 };
}
export function moveFrame(frame, x, y) {
    const { maxX, maxY } = bounds(frame);
    frame.x = clamp(x, -maxX, maxX);
    frame.y = clamp(y, -maxY, maxY);
    return frame;
}
export function zoomFrame(frame, zoom, pointX = OUTPUT / 2, pointY = OUTPUT / 2) {
    const newZoom = clamp(zoom, 0.15, 6);
    const factor = newZoom / frame.zoom;
    const dx = pointX - OUTPUT / 2;
    const dy = pointY - OUTPUT / 2;
    frame.zoom = newZoom;
    return moveFrame(frame, dx + (frame.x - dx) * factor, dy + (frame.y - dy) * factor);
}
export function frameRect(frame) {
    const width = frame.width * frame.ratio * frame.zoom;
    const height = frame.height * frame.ratio * frame.zoom;
    return { width, height, left: (OUTPUT - width) / 2 + frame.x, top: (OUTPUT - height) / 2 + frame.y };
}
export function drawFrame(ctx, image, frame) {
    ctx.clearRect(0, 0, OUTPUT, OUTPUT);
    if (!image || !frame) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const rect = frameRect(frame);
    ctx.drawImage(image, rect.left, rect.top, rect.width, rect.height);
}
