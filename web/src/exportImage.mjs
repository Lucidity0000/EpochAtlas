import { download } from './ui.jsx'

export async function exportImage(svg, type, stem = 'plot') {
  if (type === 'SVG') return download(stem + '.svg', svg, 'image/svg+xml')
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await img.decode()
  const canvas = document.createElement('canvas')
  // Keep multi-panel downloads inside the browser's canvas limits.
  const scale = Math.min(
    2,
    16384 / Math.max(img.width, img.height),
    Math.sqrt(24e6 / (img.width * img.height)),
  )
  canvas.width = Math.round(img.width * scale)
  canvas.height = Math.round(img.height * scale)
  const context = canvas.getContext('2d')
  if (!context || !canvas.width || !canvas.height)
    throw Error('This figure is too large to rasterize. Export SVG to keep every panel.')
  context.drawImage(img, 0, 0, canvas.width, canvas.height)
  if (type === 'PDF') {
    const { jsPDF } = await import('jspdf')
    const factor = Math.min(1, 14400 / Math.max(img.width, img.height))
    const width = img.width * factor,
      height = img.height * factor
    const pdf = new jsPDF({
      orientation: img.width > img.height ? 'landscape' : 'portrait',
      unit: 'pt',
      format: [width, height],
    })
    pdf.addImage(canvas.toDataURL(), 'PNG', 0, 0, width, height)
    pdf.save(stem + '.pdf')
    return
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve))
  if (!blob) throw Error('Unable to render the figure. Try SVG instead.')
  if (type === 'Copy') {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      return
    } catch {
      throw Error('Clipboard access is unavailable. Download the PNG to save this image.')
    }
  }
  download(stem + '.png', blob, 'image/png')
}
