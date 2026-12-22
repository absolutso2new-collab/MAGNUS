import { nativeImage } from 'electron';

const MAX_SIDE = 1568;

/** A big photo becomes a JPEG with the longest side of about 1568 pixels: faster for the models and enough to read and recognise. */
export function shrinkPicture(data: Uint8Array): Uint8Array | undefined {
  try {
    const image = nativeImage.createFromBuffer(Buffer.from(data));
    if (image.isEmpty()) return undefined;
    const { width, height } = image.getSize();
    const longest = Math.max(width, height);
    const out = longest > MAX_SIDE ? image.resize({ width: Math.round((width * MAX_SIDE) / longest), height: Math.round((height * MAX_SIDE) / longest), quality: 'good' }) : image;
    return new Uint8Array(out.toJPEG(85));
  } catch {
    return undefined;
  }
}
