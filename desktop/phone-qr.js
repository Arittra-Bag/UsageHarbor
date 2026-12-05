"use strict";
// Version 6-L holds the longest IPv4 pairing URL, with two equal Reed-Solomon blocks.
let phoneQr;
{
  function pack(bytes) {
    const bits = [];
    const add = (n, count) => { for (let i = count - 1; i >= 0; i--) bits.push((n >>> i) & 1); };
    add(4, 4); add(bytes.length, 8); for (const byte of bytes) add(byte, 8);
    for (let i = 0; i < 4 && bits.length < 1088; i++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((n, bit) => n * 2 + bit, 0));
    for (let i = 0; data.length < 136; i++) data.push(i % 2 ? 17 : 236);
    return data;
  }
  function multiply(a, b) {
    let result = 0;
    while (b) {
      if (b & 1) result ^= a;
      b >>>= 1;
      a <<= 1;
      if (a & 256) a ^= 285;
    }
    return result;
  }
  function addParity(data) {
    let polynomial = [1];
    let root = 1;
    for (let i = 0; i < 18; i++) {
      const next = new Array(polynomial.length + 1).fill(0);
      for (let j = 0; j < polynomial.length; j++) { next[j] ^= polynomial[j]; next[j + 1] ^= multiply(polynomial[j], root); }
      polynomial = next; root = multiply(root, 2);
    }
    const blocks = [data.slice(0, 68), data.slice(68)];
    const checks = blocks.map(block => {
      const remainder = new Array(18).fill(0);
      for (const byte of block) {
        const factor = byte ^ remainder.shift(); remainder.push(0);
        for (let i = 0; i < 18; i++) remainder[i] ^= multiply(polynomial[i + 1], factor);
      }
      return remainder;
    });
    const encoded = [];
    for (let i = 0; i < 68; i++) for (const block of blocks) encoded.push(block[i]);
    for (let i = 0; i < 18; i++) for (const block of checks) encoded.push(block[i]);
    return encoded;
  }
  function layout(encoded) {
    const size = 41, matrix = Array.from({ length: size }, () => new Array(size).fill(null));
    function drawPatterns() {
      function set(x, y, on) { if (x >= 0 && y >= 0 && x < size && y < size) matrix[y][x] = on; }
      function finder(cx, cy) { for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, d !== 2 && d !== 4); } }
      finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
      for (let i = 8; i < size - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(34 + x, 34 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
      const format = 0x77c4;
      for (let i = 0; i < 15; i++) {
        const bit = !!((format >>> i) & 1);
        if (i < 6) set(8, i, bit); else if (i < 8) set(8, i + 1, bit); else if (i === 8) set(7, 8, bit); else set(14 - i, 8, bit);
        if (i < 8) set(size - 1 - i, 8, bit); else set(8, size - 15 + i, bit);
      }
      set(8, size - 8, true);
    }
    function placeColumn(right, up, index) {
      for (let step = 0; step < size; step++) {
        const y = up ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const x = right - dx;
          if (matrix[y][x] !== null) continue;
          const bit = index < encoded.length * 8 ? (encoded[index >>> 3] >>> (7 - index % 8)) & 1 : 0;
          matrix[y][x] = !!(bit ^ ((x + y) % 2 === 0)); index++;
        }
      }
      return index;
    }
    function placeData() {
      let index = 0, up = true;
      for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right--;
        index = placeColumn(right, up, index);
        up = !up;
      }
    }
    drawPatterns();
    placeData();
    return matrix;
  }
  phoneQr = value => {
    const bytes = new TextEncoder().encode(value);
    if (bytes.length > 134) throw new Error("Phone link is too long.");
    return layout(addParity(pack(bytes)));
  };
}
if (typeof module !== "undefined") module.exports = { phoneQr };
