import { PNG } from 'pngjs';
import { RgbaImage } from './image.ts';

/** Encodes an RGBA image as PNG bytes. */
export function encodePng(image: RgbaImage): Buffer {
  const png = new PNG({ width: image.width, height: image.height });
  png.data.set(image.data);
  return PNG.sync.write(png, { colorType: 6 });
}

/** Decodes PNG bytes into an RGBA image. */
export function decodePng(bytes: Buffer): RgbaImage {
  const png = PNG.sync.read(bytes);
  const image = new RgbaImage(png.width, png.height);
  image.data.set(png.data);
  return image;
}
