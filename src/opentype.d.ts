declare module 'opentype.js' {
  class Path { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; curveTo(a: number, b: number, c: number, d: number, x: number, y: number): void; close(): void }
  class Glyph { constructor(o: { name: string; unicode?: number; advanceWidth: number; path: Path }) }
  class Font { constructor(o: object); toArrayBuffer(): ArrayBuffer }
  const opentype: { Path: typeof Path; Glyph: typeof Glyph; Font: typeof Font }
  export default opentype
}
