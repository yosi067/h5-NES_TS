/** 壓縮；舊的瀏覽器沒有就原樣送，收的一邊兩種都認得。 */
const isZipped = (bytes: Uint8Array): boolean => bytes[0] === 0x1f && bytes[1] === 0x8b;

async function pipe(bytes: Uint8Array, stream: GenericTransformStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array>)).arrayBuffer());
}

export async function zip(bytes: Uint8Array): Promise<Uint8Array> {
  return typeof CompressionStream === 'undefined' ? bytes : pipe(bytes, new CompressionStream('gzip'));
}

export async function unzip(bytes: Uint8Array): Promise<Uint8Array> {
  return isZipped(bytes) ? pipe(bytes, new DecompressionStream('gzip')) : bytes;
}
