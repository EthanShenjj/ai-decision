import { readTrackingBatch } from './lifetime-files'

self.onmessage = async ({ data }: MessageEvent<File[]>) => {
  try {
    self.postMessage({ batch: await readTrackingBatch(data) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '请检查导入文件。' })
  }
}
