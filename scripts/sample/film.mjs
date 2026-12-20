// A local canvas supplies both the player and the byte-range checks. No archive media is read.
export async function sampleFilm(browser) {
  const page = await browser.newPage()
  try {
    const bytes = await page.evaluate(async () => {
      const mimeType = 'video/mp4;codecs=avc1.42001E'
      if (!window.MediaRecorder?.isTypeSupported(mimeType)) return null
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const ctx = canvas.getContext('2d')
      const stream = canvas.captureStream(24)
      const chunks = []
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 500000 })
      const done = new Promise((resolve, reject) => {
        recorder.onstop = resolve
        recorder.onerror = reject
        recorder.ondataavailable = event => chunks.push(event.data)
      })
      recorder.start()
      for (let i = 0; i < 64; i++) {
        ctx.fillStyle = '#315b54'
        ctx.fillRect(0, 0, 640, 360)
        ctx.fillStyle = '#f9eee1'
        ctx.font = '24px serif'
        ctx.fillText('本机合成影片  /  ' + String(i + 1).padStart(3, '0'), 60, 300)
        ctx.beginPath()
        ctx.arc(80 + i * 7.5, 210 - Math.sin(i / 20) * 135, 36, 0, Math.PI * 2)
        ctx.fill()
        await new Promise(resolve => setTimeout(resolve, 42))
      }
      recorder.stop()
      await done
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())]
    })
    return bytes && Buffer.from(bytes)
  } finally {
    await page.close()
  }
}
