import { createWorker, OEM, PSM } from 'tesseract.js';
import { bookingFromOcr } from './booking-recognition';

function ocrAssetUrl(filename: string): string {
  return new URL(`ticket-ocr/${filename}`, new URL(import.meta.env.BASE_URL, window.location.href)).href;
}

function beforeAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** 仅请求与应用一起发布的引擎和字库。截图字节直接交给本机 Worker，不经网络。 */
export async function recognizeBookingOnDevice(
  imageDataUrl: unknown,
  planContext: unknown,
  signal: AbortSignal,
  onProgress: (stage: string) => void,
) {
  const image = typeof imageDataUrl === 'string' && /^data:(image\/(?:jpeg|jpg|png|webp));base64,/.exec(imageDataUrl);
  if (!image || typeof imageDataUrl !== 'string') throw new Error('请选择清晰的 PNG、JPG 或 WebP 订单截图');
  const base64 = imageDataUrl.slice(image[0].length);
  if (!base64 || base64.length > 8 * 1024 * 1024) throw new Error('截图过大或为空，请裁切后重试');
  signal.throwIfAborted();
  let imageBlob: Blob;
  try {
    const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
    imageBlob = new Blob([bytes], { type: image[1] });
  } catch {
    throw new Error('截图读取失败，请重新选择图片');
  }
  onProgress('正在加载本机文字识别资源…');

  // 引擎和字库使用本应用的固定资源，关闭引擎的默认 CDN 与额外持久化缓存。
  let notifyWorkerFailure: (() => void) | undefined;
  const workerFailure = new Promise<never>((_, reject) => {
    notifyWorkerFailure = () => reject(new Error('本机文字识别引擎加载或运行失败，请重试'));
  });
  const initialization = createWorker(['chi_sim', 'eng'], OEM.LSTM_ONLY, {
    workerPath: ocrAssetUrl('worker.js'),
    corePath: ocrAssetUrl('core.wasm.js'),
    langPath: ocrAssetUrl(''),
    workerBlobURL: false,
    cacheMethod: 'none',
    errorHandler: notifyWorkerFailure,
  });
  try {
    const worker = await beforeAbort(Promise.race([initialization, workerFailure]), signal);
    onProgress('正在设备上识别票据文字…');
    await beforeAbort(worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO }), signal);
    const result = await beforeAbort(worker.recognize(imageBlob), signal);
    return { bookings: [bookingFromOcr(result.data.text, planContext)], providerLabel: '本机 OCR' };
  } finally {
    // 完成或取消后释放 WASM 内存；初始化尚未结束时，等 Worker 就绪后也立即关闭。
    void initialization.then((worker) => worker.terminate()).catch(() => {});
  }
}
