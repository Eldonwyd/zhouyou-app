import type { BookingKind, BookingRecord } from './planner-types.ts';
import { createLocalId } from './utils.ts';

const TRAIN_CODE = /\b(?:[GCDZTKYS]\s?\d{1,4}|\d{4}(?=\s*次))\b/gi;
const FLIGHT_CODE = /\b(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{3,4}\b/gi;
const DATE = /(?<!\d)(?:(20\d{2})[-./年]\s*)?(\d{1,2})[-./月]\s*(\d{1,2})(?:日|号)?(?!\d)/g;
const TIME = /\b(?:[01]?\d|2[0-3])[:：][0-5]\d\b/g;

const PAPER_TICKET_CUE = /检票口|报销凭证|仅用于纪念|退票改签|限乘当日当次车|新空调|二等座|一等座|商务座|特等座|一等卧|二等卧|动卧|高级软卧|软卧|硬卧|软座|硬座|无座|\d{1,2}:\d{2}\s*开/;
const BOILERPLATE_LINE = /报销凭证|遗失不补|退票改签|交回车站|仅用于纪念|限乘当日当次车|中国铁路祝您|买票请到|扫码关注|铁路畅行|微信扫一扫/;
const INVALID_STATION_NAME = /^(?:交回车站|回车站|本站|车站|火车站|高铁站|动车站|始发站|到达站|出发站|终到站|上车站|下车站|售票站|地铁站|公交站|汽车站|检票口|报销凭证|退票改签|纪念使用|二等座|一等座|商务座|特等座|硬座|软座|硬卧|软卧|无座|新空调)$/;
const SEAT_CLASS_RE = /(?:商务座|特等座|一等座|二等座|一等卧|二等卧|动卧|高级软卧|软卧|硬卧|软座|硬座|无座)/;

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
  const matched = value.match(TIME)?.[0];
  if (!matched) return '';
  const [h, m] = matched.replace('：', ':').split(':');
  return `${h.padStart(2, '0')}:${m}`;
}

function place(value: string): string {
  // 车站和时间常并排，地点栏只取可读的地名文字。
  const stripped = value
    .replace(TIME, '')
    .replace(/^[\s“”"'‘’\-—–>→⟶➜·|｜:：]+|[\s“”"'‘’\-—–>→⟶➜·|｜:：]+$/g, '')
    .trim();
  if (!stripped || INVALID_STATION_NAME.test(stripped)) return '';
  return /[A-Za-z\u3400-\u9fff]/.test(stripped) ? stripped.slice(0, 60) : '';
}

function cleanStationToken(raw: string): string {
  const trimmed = raw.replace(/^[\s“”"'‘’\-—–>→⟶➜·|｜:：]+|[\s“”"'‘’\-—–>→⟶➜·|｜:：]+$/g, '').trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 12) return '';
  if (INVALID_STATION_NAME.test(trimmed)) return '';
  if (/检票|报销|退票|改签|纪念|凭证|遗失|当日|当次/.test(trimmed)) return '';
  return trimmed;
}

/** 从“宜昌东站 D958 ”南京南站”这类含噪声箭头/引号的纸质票主行提取起终点与车次。 */
function extractTrainRouteFromLines(lines: string[], preferredCode: string): { from: string; to: string; code: string } | null {
  const codePatterns = preferredCode
    ? [new RegExp(preferredCode.replace(/([A-Z])(\d+)/i, '$1\\s?$2'), 'i')]
    : [/\b([GCDZTKYS]\s?\d{1,4})\b/i, /\b(\d{4})\b/];

  for (const line of lines) {
    if (BOILERPLATE_LINE.test(line)) continue;
    for (const pattern of codePatterns) {
      const m = pattern.exec(line);
      if (!m) continue;
      const before = line.slice(0, m.index);
      const after = line.slice(m.index + m[0].length);
      const leftMatch = before.match(/([\u3400-\u9fff]{2,10}站?)[\s“”"'‘’\-—–~_>→⟶➜·|｜]*$/);
      const rightMatch = after.match(/^[\s“”"'‘’\-—–~_>→⟶➜·|｜]*([\u3400-\u9fff]{2,10}站?)/);
      const from = cleanStationToken(leftMatch?.[1] || '');
      const to = cleanStationToken(rightMatch?.[1] || '');
      if (from && to && from !== to) {
        const matchedCode = (preferredCode || m[1] || m[0]).replace(/\s/g, '').toUpperCase();
        // 4位纯数字车次（如绿皮普快 1461）仅在两侧至少有一侧带“站”或非年份时采用
        if (/^\d{4}$/.test(matchedCode) && /^20\d{2}$/.test(matchedCode)) continue;
        return { from, to, code: matchedCode };
      }
    }
  }
  return null;
}

/** 当纸质车票两站被 OCR 拆到不同行时，按顺序提取顶部非模板区域的“XX站”对。 */
function extractStationPairFallback(lines: string[]): { from: string; to: string } | null {
  const stations: string[] = [];
  for (const line of lines) {
    if (BOILERPLATE_LINE.test(line)) continue;
    for (const match of line.matchAll(/([\u3400-\u9fff]{2,9}站)/g)) {
      const candidate = cleanStationToken(match[1]);
      if (candidate && !stations.includes(candidate)) {
        stations.push(candidate);
      }
    }
    if (stations.length >= 2) break;
  }
  return stations.length >= 2 ? { from: stations[0], to: stations[1] } : null;
}

function extractTrainSeatGateInfo(ticketText: string, ticketLines: string[], isPaperTrain: boolean): string {
  const seatMatch = ticketText.match(/\d{1,2}\s*车\s*(?:厢)?\s*\d{1,3}\s*[A-Fa-f]?\s*(?:号|座)?(?:\s*[上中下]铺)?/);
  let seat = seatMatch?.[0].replace(/\s+/g, ' ').trim() || labeled(ticketLines, /^(?:座位号|座位)\s*:\s*/);

  // 蓝色/红色纸质票底纹干扰时，“1车8A号”偶会被 OCR 读成 “1%#8As” 或 “1=8As”（紧跟在“11:56开”后）
  if (!seat && isPaperTrain) {
    const noisySeat = ticketText.match(/开\s+(\d{1,2})\s*[^\u3400-\u9fffA-Za-z0-9\s]{1,3}\s*(\d{1,3})\s*([A-Fa-f])\s*(?:号|座|s)?/);
    if (noisySeat) {
      seat = `${noisySeat[1]}车${noisySeat[2]}${noisySeat[3].toUpperCase()}号`;
    }
  }

  const seatClass = ticketText.match(SEAT_CLASS_RE)?.[0] || '';
  const gateBefore = ticketText.match(/([A-Za-z]?\d{1,2}[A-Za-z]?)\s*检票口/);
  const gateAfter = ticketText.match(/检票口?\s*[:：]?\s*([A-Za-z0-9\-东西南北上下层]{1,10})/);
  let gate = '';
  if (gateBefore?.[1]) {
    gate = `${gateBefore[1].toUpperCase()}检票口`;
  } else if (gateAfter?.[1] && !/^(?:时间|信息|状态|提示)$/.test(gateAfter[1])) {
    gate = `检票口${gateAfter[1].toUpperCase()}`;
  }

  const parts: string[] = [];
  if (seat) parts.push(seat);
  if (seatClass && !seat.includes(seatClass)) parts.push(seatClass);
  if (gate && !seat.includes(gate)) parts.push(gate);
  return parts.join(' · ');
}

/** 从设备内 OCR 结果提取可核对的票面字段。未知的日期、金额和地点保持空白。 */
export function bookingFromOcr(text: string, planContext: unknown): BookingRecord {
  const lines = text.normalize('NFKC').split(/\r?\n/).map((line) => line
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/(\d)\s+(?=[年月日号开元车厢座铺检])/g, '$1')
    .replace(/([年月日￥¥])\s+(?=\d)/g, '$1')
    .replace(/(\d)\s*[:：]\s*(?=\d)/g, '$1:')
    .trim()).filter(Boolean);

  // 过滤可能包含乘客姓名、证件号码或误判为车次的订单编号的行。
  const ticketLines = lines.filter((line) => !/^(?:订单编号|订单号码|订单号|证件号|身份证|手机号|联系电话|旅客|乘客|乘车人|姓名)\s*:/.test(line));
  const ticketText = ticketLines.join('\n');
  const coreLines = ticketLines.filter((line) => !BOILERPLATE_LINE.test(line));
  const coreText = coreLines.join('\n');

  const isPaperTicket = PAPER_TICKET_CUE.test(ticketText);
  const flight = /航班|登机牌|航空|起飞机场/.test(ticketText);
  const codeSet = new Set(Array.from(coreText.matchAll(flight ? FLIGHT_CODE : TRAIN_CODE), (match) => match[0].replace(/\s/g, '').toUpperCase()));

  // 若纸质车票底部噪声误扫出额外码，但主行明确有“出发站 车次 到达站”，优先采用主行车次。
  const routeLineMatch = !flight ? extractTrainRouteFromLines(coreLines, '') : null;
  if (codeSet.size > 1 && !(isPaperTicket && routeLineMatch?.code)) {
    throw new Error('截图里有多个车次或航班，请裁切到一张票据再识别');
  }

  const code = (isPaperTicket && routeLineMatch?.code) || [...codeSet][0] || (!flight ? routeLineMatch?.code || '' : '');
  let kind: BookingKind = 'other';
  if (flight) kind = 'flight';
  else if (code || isPaperTicket || /火车票|车次|铁路|检票口|高铁|动车/.test(ticketText)) kind = 'train';
  else if (/酒店|民宿|入住|退房/.test(ticketText)) kind = 'hotel';
  else if (/门票|景区|入场券|演出/.test(ticketText)) kind = 'ticket';

  const hotelName = kind === 'hotel'
    ? labeled(ticketLines, /^(?:酒店名称|住宿名称|酒店)\s*:\s*/) || ticketLines.find((line) => /^[\u3400-\u9fff\w()· -]{2,50}(?:酒店|民宿|宾馆)$/.test(line)) || ''
    : '';
  const ticketName = kind === 'ticket' ? labeled(ticketLines, /^(?:景点(?:名称)?|景区(?:名称)?|门票名称|演出名称|项目名称)\s*:\s*/) : '';
  const route = coreLines.map((line) => line.match(/([^→⟶➜]+)[→⟶➜]([^→⟶➜]+)/)).find(Boolean);
  const trainRoute = kind === 'train'
    ? (routeLineMatch || extractTrainRouteFromLines(coreLines, code))
    : null;
  const stationPair = kind === 'train' && !trainRoute && !route
    ? extractStationPairFallback(coreLines)
    : null;

  const fromLocation = place(
    labeled(ticketLines, /^(?:出发站|始发站|上车站|起飞机场|出发地|出发)\s*:\s*/)
    || route?.[1]
    || trainRoute?.from
    || stationPair?.from
    || '',
  );
  const toLocation = place(
    labeled(ticketLines, /^(?:到达站|终到站|下车站|到达机场|目的地|到达)\s*:\s*/)
    || route?.[2]
    || trainRoute?.to
    || stationPair?.to
    || '',
  );

  if (!code && !hotelName && !ticketName && (!(fromLocation && toLocation) || kind === 'other')) {
    throw new Error('截图中未识别到清晰的车票、航班、酒店或门票信息，请裁切票面或手动填写');
  }

  // 下单和付款时间不能当成出发时间。纸质车票仅有发车时刻（如 11:56开），也应准确提取。
  const scheduleText = coreLines.filter((line) => !/下单时间|付款时间|支付时间|订单创建|出票时间|购票时间/.test(line)).join('\n');
  const dates = [...new Set(bookingDates(scheduleText, planContext))];
  const times = scheduleText.match(TIME) ?? [];
  const departWithKai = scheduleText.match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*开/);
  const startTime = cleanTime(
    labeled(ticketLines, /^(?:出发时间|发车时间|起飞时间|入住时间|发车|起飞)\s*:\s*/)
    || (departWithKai ? `${departWithKai[1]}:${departWithKai[2]}` : '')
    || (times.length === 2 ? times[0] : (times.length === 1 && (kind === 'train' || kind === 'flight' || isPaperTicket) ? times[0] : '')),
  );
  const endTime = cleanTime(
    labeled(ticketLines, /^(?:到达时间|抵达时间|落地时间|退房时间|抵达|落地)\s*:\s*/)
    || (times.length === 2 && !departWithKai ? times[1] : ''),
  );

  const amountMatch = ticketText.match(/(?:票价|实付(?:金额)?|支付金额|订单金额)\s*:?\s*[¥￥]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/)
    ?? ticketText.match(/[¥￥]\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/)
    ?? coreLines
      .filter((line) => !/优惠|立减|满减|手续费|退票费/.test(line))
      .join('\n')
      .match(/(?<!\d)(\d{1,5}(?:\.\d{1,2})?)\s*元/);
  const amount = amountMatch ? Number(amountMatch[1].replaceAll(',', '')) : NaN;

  const seatOrRoom = kind === 'hotel'
    ? labeled(ticketLines, /^(?:房型|房间类型)\s*:\s*/)
    : extractTrainSeatGateInfo(ticketText, ticketLines, kind === 'train' && isPaperTicket);

  return {
    id: createLocalId(), kind, code, fromLocation, toLocation, hotelName,
    title: hotelName || ticketName || [code, [fromLocation, toLocation].filter(Boolean).join(' → ')].filter(Boolean).join(' '),
    date: dates.length <= 2 ? dates[0] || '' : '', endDate: dates.length === 2 ? dates[1] : '', startTime, endTime, city: '',
    amountYuan: Number.isFinite(amount) ? amount : null,
    seatOrRoom, note: '', createdAt: new Date().toISOString(),
  };
}
