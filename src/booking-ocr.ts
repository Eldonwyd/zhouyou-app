import { createWorker, OEM, PSM } from 'tesseract.js';
import type { BookingRecord } from './planner-types';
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

/**
 * 纸质车票（蓝票/红票）与暗色截图自适应预处理：
 * - 用 max(R, G, B) 淡化青蓝色高铁磁票与粉红色纸质票底纹，保留深色印刷文字的完整抗锯齿笔画；
 * - 若检测到深色模式截图（中位亮度偏暗），自动反色为白底黑字；
 * - 线性百分位对比度拉伸，提升小字号席位、检票口与日期的识别率。
 */
async function preprocessTicketBlob(imageBlob: Blob): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(imageBlob);
    const maxDim = Math.max(bitmap.width, bitmap.height);
    let scale = 1;
    if (maxDim > 1800) scale = 1800 / maxDim;
    else if (maxDim < 1200 && maxDim > 0) scale = Math.min(1.8, 1400 / maxDim);

    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);

    const imgData = ctx.getImageData(0, 0, width, height);
    const pixels = imgData.data;
    const totalPixels = width * height;
    const hist = new Uint32Array(256);
    const stride = Math.max(1, Math.floor(totalPixels / 40000));

    let sampleCount = 0;
    for (let p = 0; p < totalPixels; p += stride) {
      const idx = p * 4;
      const v = Math.max(pixels[idx], pixels[idx + 1], pixels[idx + 2]);
      hist[v]++;
      sampleCount++;
    }

    const percentile = (ratio: number): number => {
      const target = Math.max(1, Math.floor(sampleCount * ratio));
      let acc = 0;
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= target) return i;
      }
      return 255;
    };

    const median = percentile(0.5);
    const isDarkMode = median < 110;
    const low = isDarkMode ? Math.min(percentile(0.15), 90) : Math.min(percentile(0.02) + 8, 70);
    const high = isDarkMode ? Math.max(percentile(0.96), 190) : Math.max(percentile(0.82), low + 65);
    const span = Math.max(24, high - low);

    for (let i = 0; i < pixels.length; i += 4) {
      const raw = isDarkMode
        ? Math.round(pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114)
        : Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
      let stretched = Math.round(((raw - low) / span) * 255);
      if (stretched < 0) stretched = 0;
      else if (stretched > 255) stretched = 255;
      const out = isDarkMode ? 255 - stretched : stretched;
      pixels[i] = out;
      pixels[i + 1] = out;
      pixels[i + 2] = out;
      pixels[i + 3] = 255;
    }

    ctx.putImageData(imgData, 0, 0);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

function bookingCompletenessScore(record: BookingRecord): number {
  let score = 0;
  if (record.code) score += 3;
  if (record.fromLocation) score += 3;
  if (record.toLocation) score += 3;
  if (record.date) score += 2;
  if (record.startTime) score += 2;
  if (record.amountYuan != null && Number.isFinite(record.amountYuan)) score += 2;
  if (record.seatOrRoom) score += 2;
  if (record.endTime) score += 1;
  return score;
}

function isBookingComplete(record: BookingRecord): boolean {
  if (record.kind === 'train' || record.kind === 'flight') {
    return Boolean(record.code && record.fromLocation && record.toLocation && record.date && record.startTime);
  }
  return Boolean(record.title && (record.date || record.amountYuan != null));
}

function mergeBookings(primary: BookingRecord, secondary: BookingRecord): BookingRecord {
  const best = bookingCompletenessScore(secondary) > bookingCompletenessScore(primary) ? secondary : primary;
  const fallback = best === primary ? secondary : primary;
  const fromLocation = best.fromLocation || fallback.fromLocation;
  const toLocation = best.toLocation || fallback.toLocation;
  const code = best.code || fallback.code;
  const seatOrRoom = (best.seatOrRoom?.length || 0) >= (fallback.seatOrRoom?.length || 0)
    ? best.seatOrRoom
    : fallback.seatOrRoom;
  return {
    ...best,
    code,
    fromLocation,
    toLocation,
    date: best.date || fallback.date,
    endDate: best.endDate || fallback.endDate,
    startTime: best.startTime || fallback.startTime,
    endTime: best.endTime || fallback.endTime,
    amountYuan: best.amountYuan ?? fallback.amountYuan,
    seatOrRoom,
    title: best.hotelName || best.title || [code, [fromLocation, toLocation].filter(Boolean).join(' → ')].filter(Boolean).join(' '),
  };
}

/** 仅请求与应用一起发布的引擎和字库。截图字节直接交给本机 Worker，不经网络。 */
export async function recognizeBookingOnDevice(
  imageDataUrl: unknown,
  planContext: unknown,
  signal: AbortSignal,
  onProgress: (stage: string) => void,
) {
  const image = typeof imageDataUrl === 'string' && /^data:(image\/(?:jpeg|jpg|png|webp));base64,/.exec(imageDataUrl);
  if (!image || typeof imageDataUrl !== 'string') throw new Error('请选择清晰的 PNG、JPG 或 WebP 票据图片');
  const base64 = imageDataUrl.slice(image[0].length);
  if (!base64 || base64.length > 8 * 1024 * 1024) throw new Error('图片过大或为空，请裁切后重试');
  signal.throwIfAborted();
  let imageBlob: Blob;
  try {
    const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
    imageBlob = new Blob([bytes], { type: image[1] });
  } catch {
    throw new Error('图片读取失败，请重新选择图片');
  }
  onProgress('正在增强票面对比度并加载识别引擎…');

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
    const [worker, enhancedBlob] = await Promise.all([
      beforeAbort(Promise.race([initialization, workerFailure]), signal),
      beforeAbort(preprocessTicketBlob(imageBlob), signal),
    ]);
    await beforeAbort(worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO }), signal);

    let primaryBooking: BookingRecord | null = null;
    let primaryError: unknown = null;

    if (enhancedBlob) {
      onProgress('正在识别票面文字（纸质票/截图增强）…');
      const enhancedRes = await beforeAbort(worker.recognize(enhancedBlob), signal);
      try {
        primaryBooking = bookingFromOcr(enhancedRes.data.text, planContext);
      } catch (err) {
        primaryError = err;
      }
      if (primaryBooking && isBookingComplete(primaryBooking)) {
        return { bookings: [primaryBooking], providerLabel: '本机 OCR' };
      }
    }

    onProgress(primaryBooking ? '正在补充校对票面细节…' : '正在设备上识别票据文字…');
    const rawRes = await beforeAbort(worker.recognize(imageBlob), signal);
    let rawBooking: BookingRecord | null = null;
    let rawError: unknown = null;
    try {
      rawBooking = bookingFromOcr(rawRes.data.text, planContext);
    } catch (err) {
      rawError = err;
    }

    if (primaryBooking && rawBooking) {
      return { bookings: [mergeBookings(primaryBooking, rawBooking)], providerLabel: '本机 OCR' };
    }
    if (primaryBooking) return { bookings: [primaryBooking], providerLabel: '本机 OCR' };
    if (rawBooking) return { bookings: [rawBooking], providerLabel: '本机 OCR' };
    throw rawError ?? primaryError ?? new Error('未识别到清晰的票据信息，请裁切票面或拍平纸质车票后重试');
  } finally {
    // 完成或取消后释放 WASM 内存；初始化尚未结束时，等 Worker 就绪后也立即关闭。
    void initialization.then((worker) => worker.terminate()).catch(() => {});
  }
}
