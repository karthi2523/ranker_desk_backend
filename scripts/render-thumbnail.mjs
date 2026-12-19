import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [source, output, mode] = process.argv.slice(2)
const scaleFor = (width, height) => Math.min(480 / width, 560 / height)
function surface(width, height) {
    const canvas = createCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    return canvas
}

async function render() {
    if (mode === 'image') {
        const bytes = await readFile(source)
        if (!(bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ||
            bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ||
            (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'))) throw Error()
        const image = await loadImage(bytes)
        const scale = Math.min(1, scaleFor(image.width, image.height))
        const canvas = surface(image.width * scale, image.height * scale)
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
        return canvas
    }
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const assets = fileURLToPath(new URL('../node_modules/pdfjs-dist/', import.meta.url)).replaceAll('\\', '/')
    const task = getDocument({ url: pathToFileURL(source).href, maxImageSize: 24000000,
        wasmUrl: assets+'wasm/', standardFontDataUrl: assets+'standard_fonts/', cMapUrl: assets+'cmaps/', cMapPacked: true,
        useSystemFonts: true, isEvalSupported: false, verbosity: 0 })
    try {
        const pdf = await task.promise
        const page = await pdf.getPage(1)
        const { width, height } = page.getViewport({scale: 1})
        const viewport = page.getViewport({scale: scaleFor(width, height)})
        const canvas = surface(viewport.width, viewport.height)
        await page.render({canvas, canvasContext: canvas.getContext('2d'), viewport}).promise
        return canvas
    } finally {
        await task.destroy()
    }
}

try {
    const canvas = await render()
    await writeFile(output, await canvas.encode('webp', 82), { flag: 'wx' })
} catch {
    process.exitCode = 1
}
