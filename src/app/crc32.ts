/**
 * CRC-32（與 ZIP 檔、各家遊戲資料庫相同的算法）：用來認得「就是這一份檔案」。
 * 不需要安全連線，也不必等待，載入遊戲途中可以直接算。
 */
const TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1;
  return value;
});


export function crc32(bytes: Uint8Array): number {
  let crc = 0xFFFFFFFF;
  for (let index = 0; index < bytes.length; index++) crc = TABLE[(crc ^ bytes[index]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
