// Copies the self-hosted fonts and OCR files out of node_modules into /public,
// so the app never has to load them from a third party.
import fs from 'node:fs'
import path from 'node:path'
import opentype from 'opentype.js'

const root = path.resolve(import.meta.dirname, '..')
const nm = path.join(root, 'node_modules')
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'src/lib/font-catalog.json'), 'utf8'))

const fontsOut = path.join(root, 'public/fonts')
fs.mkdirSync(fontsOut, { recursive: true })
const styles = { r: '400Regular', i: '400Regular_Italic', b: '700Bold', bi: '700Bold_Italic' }
for (const f of catalog) {
  const dir = path.join(nm, '@expo-google-fonts', f.id)
  for (const key of f.styles) {
    const s = styles[key]
    const ttf = fs.readdirSync(path.join(dir, s)).find((n) => n.endsWith('.ttf'))
    fs.copyFileSync(path.join(dir, s, ttf), path.join(fontsOut, `${f.id}-${key}.ttf`))
  }
}

// An empty font with round metrics. It sets the line grid in text boxes, so baselines never depend on the visible font.
const none = () => new opentype.Path()
const strut = new opentype.Font({
  familyName: 'StetStrut', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200,
  glyphs: [new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 0, path: none() }), new opentype.Glyph({ name: 'space', unicode: 32, advanceWidth: 250, path: none() })],
})
fs.writeFileSync(path.join(fontsOut, 'strut.otf'), Buffer.from(strut.toArrayBuffer()))

const ocrOut = path.join(root, 'public/ocr')
fs.mkdirSync(ocrOut, { recursive: true })
fs.copyFileSync(path.join(nm, 'tesseract.js/dist/worker.min.js'), path.join(ocrOut, 'worker.min.js'))
for (const n of fs.readdirSync(path.join(nm, 'tesseract.js-core')))
  if (/-lstm\.wasm\.js$/.test(n)) fs.copyFileSync(path.join(nm, 'tesseract.js-core', n), path.join(ocrOut, n))
for (const lang of fs.readdirSync(path.join(nm, '@tesseract.js-data')))
  fs.copyFileSync(path.join(nm, '@tesseract.js-data', lang, '4.0.0_best_int', `${lang}.traineddata.gz`), path.join(ocrOut, `${lang}.traineddata.gz`))
console.log('Assets ready: public/fonts, public/ocr')
