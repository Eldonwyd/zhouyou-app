import type { BookingKind, BookingRecord } from './planner-types.ts';
import { createLocalId } from './utils.ts';

const TRAIN_CODE = /\b(?:[GCDZTKYS]\s?\d{1,4}|\d{4}(?=\s*次))\b/gi;
const FLIGHT_CODE = /\b(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{3,4}\b/gi;
const DATE = /(?<!\d)(?:(20\d{2})[-./年]\s*)?(\d{1,2})[-./月]\s*(\d{1,2})(?:日|号)?(?!\d)/g;
const TIME = /\b(?:[01]?\d|2[0-3])[:：][0-5]\d\b/g;

/** 只读取指定标签后的值，避免把整个订单截图文本带进票夹。 */
function labeled(lines: string[], label: RegExp): string {
  for (const line of lines) {
    const match = label.exec(line);
    if (!match) continue;
    const value = line.slice(match[0].length)
      .split(/\s{2,}|[|｜]|(?:到达站|出发站|座位号|检票口)\s*:/)[0].trim();
    if (value) return value.slice(0, 80);
  }
  return '';
}

function bookingDates(text: string, planContext: unknown): string[] {
  const context = planContext && typeof planContext === 'object' ? planContext as Record<string, unknown> : {};
  const tripStart = String(context.startDate ?? '');
  const tripEnd = String(context.endDate || tripStart);
  return Array.from(text.matchAll(DATE), ([, year, month, day]) => {
    const suffix = month.padStart(2, '0') + '-' + day.padStart(2, '0');
    // 无年份时只使用行程中与票面月日吻合且唯一的日期。
    const candidates = [...new Set([tripStart.slice(0, 4), tripEnd.slice(0, 4)])]
      .map((tripYear) => tripYear + '-' + suffix).filter((date) => date >= tripStart && date <= tripEnd);
    const date = year ? year + '-' + suffix : candidates.length === 1 ? candidates[0] : '';
    const parsed = new Date(date + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
  }).filter(Boolean);
}

function cleanTime(value: string): string {
  return value.match(TIME)?.[0].padStart(5, '0') || '';
}

function place(value: string): string {
  // 车站和时间常并排，地点栏只取可读的地名文字。
  const stripped = value.replace(TIME, '').trim();
  return /[A-Za-z\u3400-\u9fff]/.test(stripped) ? stripped.slice(0, 60) : '';
}

/** 从设备内 OCR 结果提取可核对的票面字段。未知的日期、金额和地点保持空白。 */
export function bookingFromOcr(text: string, planContext: unknown): BookingRecord {
  const lines = text.normalize('NFKC').split(/\r?\n/).map((line) => line
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/(\d)\s*:\s*(?=\d)/g, '$1:').trim()).filter(Boolean);
  // 过滤可能包含乘客姓名、证件号码或误判为车次的订单编号的行。
  const ticketLines = lines.filter((line) => !/^(?:订单编号|订单号码|订单号|证件号|身份证|手机号|联系电话|旅客|乘客|乘车人|姓名)\s*:/.test(line));
  const ticketText = ticketLines.join('\n');
  const flight = /航班|登机牌|航空|起飞机场/.test(ticketText);
  const codes = new Set(Array.from(ticketText.matchAll(flight ? FLIGHT_CODE : TRAIN_CODE), (match) => match[0].replace(/\s/g, '').toUpperCase()));
  if (codes.size > 1) throw new Error('截图里有多个车次或航班，请裁切到一张票据再识别');

  const code = [...codes][0] || '';
  let kind: BookingKind = 'other';
  if (flight) kind = 'flight';
  else if (code || /火车票|车次|铁路|检票口|高铁/.test(ticketText)) kind = 'train';
  else if (/酒店|民宿|入住|退房/.test(ticketText)) kind = 'hotel';
  else if (/门票|景区|入场券|演出/.test(ticketText)) kind = 'ticket';

  const hotelName = kind === 'hotel'
    ? labeled(ticketLines, /^(?:酒店名称|住宿名称|酒店)\s*:\s*/) || ticketLines.find((line) => /^[\u3400-\u9fff\w()· -]{2,50}(?:酒店|民宿|宾馆)$/.test(line)) || ''
    : '';
  const ticketName = kind === 'ticket' ? labeled(ticketLines, /^(?:景点(?:名称)?|景区(?:名称)?|门票名称|演出名称|项目名称)\s*:\s*/) : '';
  const route = ticketLines.map((line) => line.match(/([^→⟶➜]+)[→⟶➜]([^→⟶➜]+)/)).find(Boolean);
  // 常见铁路订单把两站与车次放在同一行，不显示“出发站”“到达站”标签。
  const trainRoute = kind === 'train' && code && ticketLines
    .map((line) => line.match(/^([\u3400-\u9fff]{2,12})\s+([A-Z]\s?\d{1,4})\s+([\u3400-\u9fff]{2,12})$/i))
    .find((match) => match?.[2].replace(/\s/g, '').toUpperCase() === code);
  const fromLocation = place(labeled(ticketLines, /^(?:出发站|始发站|上车站|起飞机场|出发地|出发)\s*:\s*/) || route?.[1] || (trainRoute && trainRoute[1]) || '');
  const toLocation = place(labeled(ticketLines, /^(?:到达站|终到站|下车站|到达机场|目的地|到达)\s*:\s*/) || route?.[2] || (trainRoute && trainRoute[3]) || '');
  if (!code && !hotelName && !ticketName && (!(fromLocation && toLocation) || kind === 'other')) {
    throw new Error('截图中未识别到清晰的车票、航班、酒店或门票信息，请裁切票面或手动填写');
  }

  // 下单和付款时间不能当成出发时间。仅在票面恰有两个可读时刻时使用无标签的时刻。
  const scheduleText = ticketLines.filter((line) => !/下单时间|付款时间|支付时间|订单创建|出票时间|购票时间/.test(line)).join('\n');
  const dates = [...new Set(bookingDates(scheduleText, planContext))];
  const times = scheduleText.match(TIME) ?? [];
  const startTime = cleanTime(labeled(ticketLines, /^(?:出发时间|发车时间|起飞时间|入住时间|发车|起飞)\s*:\s*/) || (times.length === 2 ? times[0] : ''));
  const endTime = cleanTime(labeled(ticketLines, /^(?:到达时间|抵达时间|落地时间|退房时间|抵达|落地)\s*:\s*/) || (times.length === 2 ? times[1] : ''));
  const amountMatch = ticketText.match(/(?:票价|实付(?:金额)?|支付金额|订单金额)\s*:?\s*[¥￥]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/)
    ?? ticketText.match(/[¥￥]\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/);
  const amount = amountMatch ? Number(amountMatch[1].replaceAll(',', '')) : NaN;
  const seatOrRoom = kind === 'hotel'
    ? labeled(ticketLines, /^(?:房型|房间类型)\s*:\s*/)
    : ticketText.match(/\d{1,2}\s*车\s*(?:厢)?\s*\d{1,3}\s*[A-Fa-f]?\s*(?:号|座)?/)?.[0].trim() || labeled(ticketLines, /^(?:座位号|座位)\s*:\s*/);
  return {
    id: createLocalId(), kind, code, fromLocation, toLocation, hotelName,
    title: hotelName || ticketName || [code, [fromLocation, toLocation].filter(Boolean).join(' → ')].filter(Boolean).join(' '),
    date: dates.length <= 2 ? dates[0] || '' : '', endDate: dates.length === 2 ? dates[1] : '', startTime, endTime, city: '',
    amountYuan: Number.isFinite(amount) ? amount : null,
    seatOrRoom, note: '', createdAt: new Date().toISOString(),
  };
}
