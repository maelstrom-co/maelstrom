export const MAX_FRAME_BYTES = 1_048_576;

const frameTooLarge = {
  code: 1009,
  reason: 'Workspace frame too large',
} as const;

export function rejectOversizedFrame(
  message: string | ArrayBuffer | ArrayBufferView,
  maxBytes = MAX_FRAME_BYTES,
): typeof frameTooLarge | undefined {
  if (typeof message !== 'string')
    return message.byteLength > maxBytes ? frameTooLarge : undefined;

  let bytes = message.length;
  if (bytes > maxBytes) return frameTooLarge;
  if (bytes * 3 <= maxBytes) return undefined;

  // Start with one byte per code unit, then account for the additional UTF-8 bytes.
  for (let index = 0; index < message.length; index++) {
    const unit = message.charCodeAt(index);
    if (unit < 0x80) continue;
    if (unit < 0x800) {
      bytes += 1;
    } else {
      // A pair takes four bytes for two units. An unpaired surrogate is a
      // three-byte replacement character, so both cases add two bytes here.
      bytes += 2;
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const next = message.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) index++;
      }
    }
    if (bytes > maxBytes) return frameTooLarge;
  }
  return undefined;
}
