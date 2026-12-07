// Dallas/Maxim 1-Wire CRC8 (polinom x^8 + x^5 + x^4 + 1, tj. 0x31, obrađuje se od
// LSB-a, pa se koristi zrcaljena konstanta 0x8C). Isti CRC koji računa
// MicroPythonov onewire.crc8(); međuspremnik koji završava vlastitim CRC-om daje 0.
export function crc8(data: ArrayLike<number>, length = data.length): number {
  let crc = 0;
  for (let i = 0; i < length; i++) {
    let byte = data[i] & 0xff;
    for (let bit = 0; bit < 8; bit++) {
      const mix = (crc ^ byte) & 1;
      crc >>= 1;
      if (mix) crc ^= 0x8c;
      byte >>= 1;
    }
  }
  return crc;
}
