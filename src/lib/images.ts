// Responsive photo attributes. The Drive sync saves each photo at up to 1600px plus a
// phone-sized "<name>-800.jpg" copy; browsers on small screens or slow networks pick the small one.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { url } from './site';

const cache = new Map<string, { width: number; height: number } | null>();

async function sizeOf(publicPath: string) {
  if (!cache.has(publicPath)) {
    const file = join(process.cwd(), 'public', publicPath);
    let size: { width: number; height: number } | null = null;
    if (existsSync(file)) {
      const m = await sharp(file).metadata();
      if (m.width && m.height) size = { width: m.width, height: m.height };
    }
    cache.set(publicPath, size);
  }
  return cache.get(publicPath)!;
}

/** src, srcset, width and height for a site photo such as "/uploads/gdocs/x/abc.jpg". */
export async function photoAttrs(src: string, sizes: string) {
  const attrs: Record<string, string | number> = { src: url(src) };
  if (!src.startsWith('/')) return attrs; // external image: leave as is
  const full = await sizeOf(src);
  if (!full) return attrs;
  attrs.width = full.width;
  attrs.height = full.height;
  const smallPath = src.replace(/\.jpe?g$/i, '-800.jpg');
  const small = smallPath !== src ? await sizeOf(smallPath) : null;
  if (small) {
    attrs.srcset = `${url(smallPath)} ${small.width}w, ${url(src)} ${full.width}w`;
    attrs.sizes = sizes;
  }
  return attrs;
}
