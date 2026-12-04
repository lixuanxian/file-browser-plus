import { posix } from 'node:path';

export function rasterUrl(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mime = buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? 'png'
    : buf[0] === 255 && buf[1] === 216
      ? 'jpeg'
      : /^GIF8[79]a/.test(buf.toString('ascii', 0, 6))
        ? 'gif'
        : buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
          ? 'webp'
          : '';
  return mime ? 'data:image/' + mime + ';base64,' + buf.toString('base64') : '';
}

export function partPath(parent, ref) {
  if (!ref || /[\\\0]|^[a-z][a-z\d+.-]*:|^\/\//i.test(ref)) return '';
  const path = posix.normalize(ref.startsWith('/') ? ref.slice(1) : posix.join(posix.dirname(parent), ref));
  return path !== '..' && !path.startsWith('../') ? path : '';
}
