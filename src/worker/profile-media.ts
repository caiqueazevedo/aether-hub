// Inspect the container, not the filename, multipart duration or browser MIME alone.
// Deliberately support only bounded, seekable clips with a declared duration.
function matches(bytes: Uint8Array, at: number, text: string) {
  return [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));
}

function mp4(bytes: Uint8Array, data: DataView) {
  let duration = 0;
  let video = false;
  let payload = false;
  let budget = 4096;
  function boxes(start: number, end: number, path: string) {
    for (let at = start; at < end;) {
      if (--budget < 0 || at + 8 > end) return false;
      const size = data.getUint32(at);
      if (size < 8 || at + size > end) return false;
      const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      const full = path + '/' + name;
      if (full === '/moov' || full === '/moov/trak' || full === '/moov/trak/mdia') {
        if (!boxes(at + 8, at + size, full)) return false;
      } else if (full === '/moov/mvhd') {
        const v = bytes[at + 8];
        if ((v !== 0 && v !== 1) || size < (v ? 40 : 28)) return false;
        const base = at + (v ? 28 : 20);
        const ticks = v ? Number(data.getBigUint64(base + 4)) : data.getUint32(base + 4);
        duration = ticks / data.getUint32(base);
      } else if (full === '/moov/trak/mdia/hdlr' && size >= 20 && matches(bytes, at + 16, 'vide')) video = true;
      else if (full === '/mdat' && size > 8) payload = true;
      at += size;
    }
    return true;
  }
  return boxes(0, bytes.length, '') && video && payload ? duration : 0;
}

function webm(bytes: Uint8Array, data: DataView) {
  let scale = 1_000_000;
  let duration = 0;
  let video = false;
  let payload = false;
  let web = false;
  let budget = 4096;
  let at = 0;
  function vint(id: boolean) {
    const width = Math.clz32(bytes[at]) - 23;
    if (width > (id ? 4 : 8)) return NaN;
    let value = bytes[at++] & (id ? 255 : (255 >> width));
    for (let i = 1; i < width; i++) value = value * 256 + bytes[at++];
    return value;
  }
  function elements(end: number, parent: number) {
    while (at < end) {
      if (--budget < 0) return false;
      const id = vint(true);
      const size = vint(false);
      const next = at + size;
      if (!Number.isSafeInteger(next) || next > end) return false;
      if ((parent === 0 && (id === 0x1a45dfa3 || id === 0x18538067)) ||
          (parent === 0x18538067 && (id === 0x1549a966 || id === 0x1654ae6b)) ||
          (parent === 0x1654ae6b && id === 0xae)) {
        if (!elements(next, id)) return false;
      } else if (parent === 0x1a45dfa3 && id === 0x4282 && size === 4) web = matches(bytes, at, 'webm');
      else if (parent === 0x18538067 && id === 0x1f43b675 && size > 0) payload = true;
      else if (parent === 0xae && id === 0x83 && size === 1 && bytes[at] === 1) video = true;
      else if (parent === 0x1549a966 && id === 0x4489) duration = size === 8 ? data.getFloat64(at) : size === 4 ? data.getFloat32(at) : 0;
      else if (parent === 0x1549a966 && id === 0x2ad7b1 && size <= 8) scale = bytes.subarray(at, next).reduce((n, b) => n * 256 + b, 0);
      at = next;
    }
    return true;
  }
  return elements(bytes.length, 0) && web && video && payload ? duration * scale / 1e9 : 0;
}

export function inspectMedia(bytes: Uint8Array, type: string, kind: 'photo' | 'clip') {
  if (bytes.length < 24) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (kind === 'photo') {
    const valid = (type === 'image/png' && matches(bytes, 0, '\x89PNG\r\n\x1a\n') && matches(bytes, 12, 'IHDR')) ||
      (type === 'image/jpeg' && matches(bytes, 0, '\xff\xd8\xff')) ||
      (type === 'image/webp' && matches(bytes, 0, 'RIFF') && matches(bytes, 8, 'WEBPVP8'));
    return valid ? { duration: null } : null;
  }
  const duration = type === 'video/mp4' && matches(bytes, 4, 'ftyp') ? mp4(bytes, data)
    : type === 'video/webm' && data.getUint32(0) === 0x1a45dfa3 ? webm(bytes, data) : 0;
  return duration >= 5 && duration <= 10 ? { duration } : null;
}
