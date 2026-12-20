// Two different 8×4 frames (red and blue), distinct 100/200ms delays,
// infinite loop. The fixture was generated for this test.
export const gifData = 'data:image/gif;base64,R0lGODlhCAAEAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAACAAEAAAIDAABCBxIsKDBgwQDAgAh+QQBFAABACwAAAAACAAEAIEAAP8AAAAAAAAAAAAIDAABCBxIsKDBgwQDAgA7';
export const gifBytes = () => Buffer.from(gifData.split(',')[1], 'base64');
