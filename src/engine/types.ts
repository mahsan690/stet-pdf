export type Rect = [number, number, number, number]
export type Matrix = [number, number, number, number, number, number]

/** `doc:<n>` is a font lifted from the PDF itself, `lib:<id>` one of the bundled families. */
export interface TextStyle {
  font: string
  /** bundled family used for characters the document font does not contain */
  fallback: string
  bold: boolean
  italic: boolean
  size: number
  color: string
  /** extra letter and word spacing, in points */
  ls: number
  ws: number
  /** kerning kept from the original after this one character, in points */
  k?: number
  /** how far above the baseline it sits (superscripts), in points */
  r?: number
  /** opacity, when not solid */
  o?: number
}
export interface Run { text: string; style: TextStyle }

export interface Word { text: string; x0: number; y0: number; x1: number; y1: number }

/** One line of text found on a page. x/y is the start of its baseline. */
export interface SrcLine {
  id: string
  kind: 'native' | 'ocr'
  x: number
  y: number
  w: number
  angle: number
  size: number
  asc: number
  desc: number
  block: number
  runs: Run[]
  words?: Word[]
}

export interface Frame { x: number; y: number; w: number; h: number; angle: number; flipX: boolean; flipY: boolean }
/** Portion cut off each side, as a fraction of the image. */
export type Crop = [number, number, number, number]

export interface SrcImage {
  /** position in the page's content streams, e.g. "2" or "1/0" for one inside a form */
  path: string
  frame: Frame
  crop: Crop | null
  opacity: number
  pxW: number
  pxH: number
}

export interface DocFont {
  id: string
  name: string
  label: string
  bold: boolean
  italic: boolean
  fallback: string
  data: Uint8Array<ArrayBuffer>
  chars: number[]
}

export interface Extract {
  lines: SrcLine[]
  images: SrcImage[]
  fonts: DocFont[]
  /** single code points that stand for ligatures in the document fonts */
  ligatures: [number, string][]
  /** true when the page is a picture of text and has to be read by OCR first */
  needsOcr: boolean
}

/** Text placed at an exact position, in the text box's own coordinates (y down, baseline). */
export interface Frag { text: string; x: number; y: number; style: TextStyle }

interface Base { id: string; opacity?: number }
export interface TextObj extends Base {
  type: 'text'
  x: number
  y: number
  angle: number
  /** wrap width, or null for a line that grows as you type */
  w: number | null
  align: 'left' | 'center' | 'right' | 'justify'
  lh: number
  indent: number
  runs: Run[]
  frags: Frag[]
  boxW: number
  boxH: number
  src?: { lines: string[] }
  gone?: boolean
}
export interface ImageObj extends Base {
  type: 'image'
  frame: Frame
  crop: Crop | null
  /** key of an added image, or absent while it still shows the PDF's own image */
  asset?: string
  src?: { path: string }
  gone?: boolean
}
export interface InkObj extends Base { type: 'ink'; pts: [number, number][]; color: string; width: number }
export interface RectObj extends Base { type: 'highlight' | 'cover'; rect: Rect; color: string }
export type Obj = TextObj | ImageObj | InkObj | RectObj

export interface PageModel {
  key: string
  src: number
  w: number
  h: number
  rot: 0 | 90 | 180 | 270
  objs: Obj[]
}

export interface Removal { lines: SrcLine[]; images: string[] }

export interface ExportPage { page: PageModel; removal: Removal; hidden: SrcLine[] }
export interface ExportJob { pages: ExportPage[]; assets: Record<string, Uint8Array<ArrayBuffer>> }
