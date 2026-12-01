import type { BookingRecord } from './planner-types';
import { loadNationalMap, loadProvinceMap } from './map-data';
import { CHINA_PLACE_COORDS } from './china-places';

export type TicketKind = 'train' | 'flight' | 'hotel' | 'toll' | 'bus' | 'ferry' | 'ticket';

export interface TravelTicket {
  id: string;
  kind: TicketKind;
  tripId: string | null;
  tripLabel: string;
  date: string; // YYYY-MM-DD（酒店为入住日期）
  endDate?: string; // YYYY-MM-DD（酒店离店日期）
  time: string; // HH:mm
  arriveTime: string;
  fromPlace: string; // 酒店为所在城市/商圈
  toPlace: string; // 酒店为酒店/民宿名称
  code: string; // 车次 / 航班号 / 确认号 / 高速编号 / 场馆
  seatOrGate: string; // 座位 / 检票口 / 房型含早 / 舱位 / 车型ETC
  price: number;
  passenger: string; // 乘客 / 入住人 / 车牌号
  note: string;
  createdAt: string;
}

export interface TicketKindMeta {
  kind: TicketKind;
  label: string;
  shortLabel: string;
  icon: string;
  fromPlaceholder: string;
  toPlaceholder: string;
  codeLabel: string;
  codePlaceholder: string;
  seatLabel: string;
  seatPlaceholder: string;
  passengerLabel: string;
  passengerPlaceholder: string;
  routeColor: string;
}

export const TICKET_KIND_META: Record<TicketKind, TicketKindMeta> = {
  train: {
    kind: 'train',
    label: '高铁 / 火车票',
    shortLabel: '铁路',
    icon: '🚄',
    fromPlaceholder: '例如：北京南站',
    toPlaceholder: '例如：天津站',
    codeLabel: '车次',
    codePlaceholder: '如 C2015 / G128',
    seatLabel: '席别 / 座位 / 检票口',
    seatPlaceholder: '如 03车06F · 二等座 · 检票口5B',
    passengerLabel: '乘车人（可选）',
    passengerPlaceholder: '如 王小明',
    routeColor: '#2d7dd2',
  },
  flight: {
    kind: 'flight',
    label: '飞机票 / 登机牌',
    shortLabel: '航空',
    icon: '✈️',
    fromPlaceholder: '例如：北京首都 T3',
    toPlaceholder: '例如：上海虹桥 T2',
    codeLabel: '航班号',
    codePlaceholder: '如 CA1501 / MU5102',
    seatLabel: '舱位 / 座位 / 登机口',
    seatPlaceholder: '如 经济舱 · 18A · 登机口 C12',
    passengerLabel: '登机人（可选）',
    passengerPlaceholder: '如 WANG / XIAOMING',
    routeColor: '#0284c7',
  },
  hotel: {
    kind: 'hotel',
    label: '酒店 / 民宿',
    shortLabel: '住宿',
    icon: '🏨',
    fromPlaceholder: '例如：南京 · 新街口',
    toPlaceholder: '例如：全季酒店（南京新街口店）',
    codeLabel: '确认号 / 订单号（可选）',
    codePlaceholder: '如 携程 / 美团 / 华住订单号',
    seatLabel: '房型 / 含早 / 间夜',
    seatPlaceholder: '如 高级大床房 · 含双早 · 1间2晚',
    passengerLabel: '入住人（可选）',
    passengerPlaceholder: '如 王小明',
    routeColor: '#b45309',
  },
  toll: {
    kind: 'toll',
    label: '高速过路费',
    shortLabel: '高速',
    icon: '🛣️',
    fromPlaceholder: '例如：京沪高速北京站',
    toPlaceholder: '例如：天津西青收费站',
    codeLabel: '高速 / 路段',
    codePlaceholder: '如 G2 京沪高速 / ETC通道',
    seatLabel: '车型 / 通道',
    seatPlaceholder: '如 一型客车 · ETC扣费',
    passengerLabel: '车牌号（可选）',
    passengerPlaceholder: '如 京A·88888',
    routeColor: '#d97706',
  },
  bus: {
    kind: 'bus',
    label: '大巴 / 城际车票',
    shortLabel: '客运',
    icon: '🚌',
    fromPlaceholder: '例如：丽江客运站',
    toPlaceholder: '例如：香格里拉客运站',
    codeLabel: '班次 / 线路',
    codePlaceholder: '如 城际快线 08:30',
    seatLabel: '座位 / 检票口',
    seatPlaceholder: '如 12座 · 2号检票口',
    passengerLabel: '乘车人（可选）',
    passengerPlaceholder: '如 王小明',
    routeColor: '#16a34a',
  },
  ferry: {
    kind: 'ferry',
    label: '轮渡 / 船票',
    shortLabel: '航运',
    icon: '⛴️',
    fromPlaceholder: '例如：厦门邮轮中心',
    toPlaceholder: '例如：鼓浪屿三丘田码头',
    codeLabel: '航次 / 船名',
    codePlaceholder: '如 屿见号 10:10',
    seatLabel: '舱位 / 登船口',
    seatPlaceholder: '如 普通舱 · 3号登船口',
    passengerLabel: '乘客（可选）',
    passengerPlaceholder: '如 王小明',
    routeColor: '#0d9488',
  },
  ticket: {
    kind: 'ticket',
    label: '景点 / 活动票根',
    shortLabel: '票根',
    icon: '🎟️',
    fromPlaceholder: '所在城市（如：天津）',
    toPlaceholder: '景点 / 场馆名（如：天津之眼）',
    codeLabel: '票种 / 场次',
    codePlaceholder: '如 成人夜场票 / 19:30场',
    seatLabel: '区域 / 座位 / 入口',
    seatPlaceholder: '如 南门检票 · 8号轿厢',
    passengerLabel: '持票人（可选）',
    passengerPlaceholder: '如 王小明',
    routeColor: '#c026d3',
  },
};

export const TICKET_KINDS: TicketKind[] = ['train', 'flight', 'hotel', 'toll', 'bus', 'ferry', 'ticket'];

const STORAGE_KEY = 'zhouyou-ticket-wallet-v1';

export function loadTicketsFromStorage(): TravelTicket[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is TravelTicket => Boolean(item && typeof item.id === 'string'))
      .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  } catch {
    return [];
  }
}

export function saveTicketsToStorage(tickets: TravelTicket[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tickets));
  } catch {
    /* ignore storage quota error */
  }
}

/** 将行程中导入的车票 / 航班 / 酒店 / 门票预订自动同步写入出行票夹（按 booking ID 幂等更新）。 */
export function upsertBookingToTicketWallet(
  booking: BookingRecord,
  tripId: string | null,
  tripLabel: string,
): boolean {
  if (booking.kind !== 'train' && booking.kind !== 'flight' && booking.kind !== 'hotel' && booking.kind !== 'ticket') {
    return false;
  }
  const fromPlace = (booking.kind === 'hotel' ? (booking.city || booking.fromLocation || '') : (booking.fromLocation || booking.city || '')).trim();
  const toPlace = (booking.kind === 'hotel' ? (booking.hotelName || booking.title || booking.toLocation || '') : (booking.toLocation || booking.title || '')).trim();
  if (!fromPlace && !toPlace) return false;
  const walletId = `booking:${booking.id}`;
  const existing = loadTicketsFromStorage();
  const prev = existing.find((item) => item.id === walletId);
  const record: TravelTicket = {
    id: walletId,
    kind: booking.kind,
    tripId: tripId ?? prev?.tripId ?? null,
    tripLabel: tripLabel.trim() || prev?.tripLabel || '',
    date: booking.date || prev?.date || '',
    endDate: booking.endDate || prev?.endDate || '',
    time: booking.startTime || prev?.time || '',
    arriveTime: booking.endTime || prev?.arriveTime || '',
    fromPlace,
    toPlace,
    code: (booking.code || '').trim(),
    seatOrGate: (booking.seatOrRoom || '').trim(),
    price: booking.amountYuan != null && Number.isFinite(booking.amountYuan) ? booking.amountYuan : (prev?.price ?? 0),
    passenger: prev?.passenger ?? '',
    note: (booking.note || '').trim(),
    createdAt: prev?.createdAt ?? new Date().toISOString(),
  };
  const next = prev
    ? existing.map((item) => (item.id === walletId ? record : item))
    : [...existing, record];
  next.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  saveTicketsToStorage(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('zhouyou-tickets-updated'));
  }
  return true;
}

/** 全国 367 地级市/州/盟 + 300+ 县级高铁站与热门小站坐标库 [lng, lat] */
const CITY_COORDS: Record<string, [number, number]> = CHINA_PLACE_COORDS;

/** 常见机场 / 高铁枢纽别名到城市的映射 */
const HUB_ALIASES: Array<[RegExp, string]> = [
  [/首都|大兴|北京南|北京西|北京北|北京朝阳|清河|丰台/i, '北京'],
  [/虹桥|浦东|上海南|上海西|松江/i, '上海'],
  [/滨海机场|天津西|天津南|于家堡|武清|西青/i, '天津'],
  [/白云|广州南|广州东|广州北|庆盛/i, '广州'],
  [/宝安|深圳北|福田|坪山/i, '深圳'],
  [/萧山|杭州东|杭州西|杭州南/i, '杭州'],
  [/禄口|南京南/i, '南京'],
  [/天府|双流|成都东|成都南|成都西/i, '成都'],
  [/江北|重庆北|重庆西|沙坪坝/i, '重庆'],
  [/西安咸阳|西安北/i, '西安'],
  [/天河|汉口|武昌|武汉东/i, '武汉'],
  [/黄花|长沙南/i, '长沙'],
  [/新郑|郑州东/i, '郑州'],
  [/胶东|流亭|青岛北|青岛西/i, '青岛'],
  [/遥墙|济南西|济南东/i, '济南'],
  [/高崎|厦门北|鼓浪屿/i, '厦门'],
  [/长乐|福州南/i, '福州'],
  [/长水|昆明南/i, '昆明'],
  [/美兰|海口东/i, '海口'],
  [/凤凰机场|亚龙湾/i, '三亚'],
  [/龙洞堡|贵阳北|贵阳东/i, '贵阳'],
  [/吴圩|南宁东/i, '南宁'],
  [/两江|桂林北|桂林西/i, '桂林'],
  [/桃仙|沈阳北|沈阳南/i, '沈阳'],
  [/周水子|大连北/i, '大连'],
  [/太平机场|哈尔滨西/i, '哈尔滨'],
  [/龙嘉|长春西/i, '长春'],
  [/武宿|太原南/i, '太原'],
  [/正定机场/i, '石家庄'],
  [/新桥|合肥南/i, '合肥'],
  [/昌北|南昌西/i, '南昌'],
  [/中川|兰州西/i, '兰州'],
  [/曹家堡/i, '西宁'],
  [/河东机场/i, '银川'],
  [/地窝堡/i, '乌鲁木齐'],
  [/贡嘎/i, '拉萨'],
  [/三义/i, '丽江'],
  [/嘎洒/i, '西双版纳'],
  [/白塔/i, '呼和浩特'],
  [/栎社/i, '宁波'],
  [/龙湾/i, '温州'],
  [/硕放/i, '无锡'],
  [/晋江机场/i, '泉州'],
  [/金湾/i, '珠海'],
  [/潮汕|揭阳机场/i, '揭阳'],
  [/三峡机场/i, '宜昌'],
  [/赤鱲角/i, '香港'],
];

const SORTED_CITY_KEYS = Object.keys(CITY_COORDS).sort((a, b) => b.length - a.length);

export interface ResolvedPlace {
  cityName: string;
  coord: [number, number];
}

export function resolvePlaceCoord(rawName: string): ResolvedPlace | null {
  const cleaned = String(rawName || '').trim();
  if (!cleaned) return null;
  for (const [pattern, city] of HUB_ALIASES) {
    if (pattern.test(cleaned) && CITY_COORDS[city]) {
      return { cityName: city, coord: CITY_COORDS[city] };
    }
  }
  for (const city of SORTED_CITY_KEYS) {
    if (cleaned.includes(city)) {
      return { cityName: city, coord: CITY_COORDS[city] };
    }
  }
  return null;
}

export function haversineKm(a: [number, number], b: [number, number]): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return Math.round(6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
}

export interface RouteSegment {
  ticket: TravelTicket;
  from: ResolvedPlace;
  to: ResolvedPlace;
  distanceKm: number;
}

export function extractRouteSegments(tickets: TravelTicket[]): RouteSegment[] {
  const ordered = [...tickets].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const segments: RouteSegment[] = [];
  for (const ticket of ordered) {
    if (ticket.kind === 'hotel' || ticket.kind === 'ticket') continue;
    const from = resolvePlaceCoord(ticket.fromPlace);
    const to = resolvePlaceCoord(ticket.toPlace);
    if (from && to && (from.cityName !== to.cityName || haversineKm(from.coord, to.coord) > 5)) {
      segments.push({
        ticket,
        from,
        to,
        distanceKm: haversineKm(from.coord, to.coord),
      });
    }
  }
  return segments;
}

/* ==================== 高清拟物票据 Canvas 绘制引擎 ==================== */

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawBarcode(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, seedStr: string, color: string) {
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i += 1) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  ctx.fillStyle = color;
  let cx = x;
  while (cx < x + w - 2) {
    hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
    const barW = ((hash >>> 0) % 3) + 1.4;
    const gap = (((hash >>> 4) & 3) % 3) + 1.6;
    if (cx + barW <= x + w) {
      ctx.fillRect(cx, y, barW, h);
    }
    cx += barW + gap;
  }
}

function drawStamp(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, topText: string, bottomText: string, color: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.22);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.78;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(0, 0, radius - 5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 13px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(topText, 0, -9);
  ctx.font = '700 11px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(bottomText, 0, 10);
  ctx.restore();
}

function drawTicketCardOnCanvas(ctx: CanvasRenderingContext2D, ticket: TravelTicket, x: number, y: number, w: number, h: number) {
  ctx.save();
  ctx.translate(x, y);

  if (ticket.kind === 'train') {
    // 经典蓝粉磁介质高铁票
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#c8e4fa');
    grad.addColorStop(0.58, '#e3f1fc');
    grad.addColorStop(0.82, '#f5e4ea');
    grad.addColorStop(1, '#f2d3de');
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = '#97c4e8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 淡网格底纹
    ctx.save();
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    ctx.clip();
    ctx.strokeStyle = 'rgba(72, 134, 194, 0.09)';
    ctx.lineWidth = 1;
    for (let gx = 20; gx < w; gx += 22) {
      ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
    }
    for (let gy = 20; gy < h; gy += 22) {
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
    }
    // 底部深蓝磁条装饰
    ctx.fillStyle = 'rgba(42, 114, 181, 0.14)';
    ctx.fillRect(0, h - 42, w, 42);
    ctx.restore();

    // 左右半圆打孔缺口
    ctx.fillStyle = '#f6efe4';
    ctx.beginPath(); ctx.arc(0, h * 0.62, 11, -Math.PI / 2, Math.PI / 2); ctx.fill();
    ctx.beginPath(); ctx.arc(w, h * 0.62, 11, Math.PI / 2, -Math.PI / 2); ctx.fill();

    // 顶部栏
    ctx.fillStyle = '#c43e3e';
    ctx.font = '700 15px "Courier New", monospace';
    ctx.fillText(`NO.${ticket.id.slice(-8).toUpperCase()}`, 26, 34);
    ctx.fillStyle = '#1e4b7a';
    ctx.textAlign = 'right';
    ctx.font = '600 15px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(ticket.seatOrGate || '电子客票 · 铁路畅行', w - 26, 34);
    ctx.textAlign = 'left';

    // 主起终点与车次
    ctx.fillStyle = '#14263a';
    ctx.font = '800 34px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(ticket.fromPlace || '出发站', 34, 102);
    ctx.textAlign = 'right';
    ctx.fillText(ticket.toPlace || '到达站', w - 34, 102);

    // 居中车次与长箭头
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1b5fa8';
    ctx.font = '800 26px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(ticket.code || 'G----', w / 2, 86);
    ctx.strokeStyle = '#1b5fa8';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(w / 2 - 78, 104);
    ctx.lineTo(w / 2 + 78, 104);
    ctx.lineTo(w / 2 + 64, 96);
    ctx.stroke();

    // 发车时间与票价
    ctx.textAlign = 'left';
    ctx.fillStyle = '#1d3247';
    ctx.font = '700 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(`${ticket.date || '日期未填'}  ${ticket.time ? `${ticket.time} 开` : ''}`, 34, 152);
    ctx.fillStyle = '#b91c1c';
    ctx.font = '800 24px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(`¥ ${Number(ticket.price || 0).toFixed(1)} 元`, 34, 192);

    ctx.fillStyle = '#334e68';
    ctx.font = '500 15px "PingFang SC", "Microsoft YaHei", sans-serif';
    const infoLine = [ticket.passenger, ticket.note].filter(Boolean).join(' · ') || '限乘当日当次车 · 周游票夹珍藏';
    ctx.fillText(infoLine.slice(0, 34), 34, 232);

    // 右下条码 + 印章
    drawBarcode(ctx, w - 210, 178, 176, 42, ticket.id + ticket.code, '#1b3550');
    drawStamp(ctx, w - 122, 134, 34, '周游票夹', '已乘纪念', '#c93b3b');
  } else if (ticket.kind === 'flight') {
    // 航空登机牌
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    ctx.fillStyle = '#fffdf9';
    ctx.fill();
    ctx.strokeStyle = '#d4dce6';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 顶部深蓝航司条
    ctx.save();
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    ctx.clip();
    const topGrad = ctx.createLinearGradient(0, 0, w, 0);
    topGrad.addColorStop(0, '#0f3d6e');
    topGrad.addColorStop(0.7, '#1d5fa3');
    topGrad.addColorStop(1, '#c8923a');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, w, 54);
    ctx.restore();

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 18px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('✈  BOARDING PASS · 登机牌', 26, 34);
    ctx.textAlign = 'right';
    ctx.font = '700 16px "Courier New", monospace';
    ctx.fillText(ticket.code || 'FLIGHT', w - 26, 34);
    ctx.textAlign = 'left';

    // 右侧副券虚线
    const stubX = w - 215;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    ctx.beginPath(); ctx.moveTo(stubX, 62); ctx.lineTo(stubX, h - 14); ctx.stroke();
    ctx.setLineDash([]);

    // 上下半圆缺口
    ctx.fillStyle = '#f6efe4';
    ctx.beginPath(); ctx.arc(stubX, 0, 11, 0, Math.PI); ctx.fill();
    ctx.beginPath(); ctx.arc(stubX, h, 11, Math.PI, Math.PI * 2); ctx.fill();

    // 航段起降
    ctx.fillStyle = '#0f2540';
    ctx.font = '800 32px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText((ticket.fromPlace || '出发地').slice(0, 8), 28, 114);
    ctx.fillStyle = '#1d5fa3';
    ctx.font = '700 24px sans-serif';
    ctx.fillText('── ✈ ──▶', 210, 112);
    ctx.fillStyle = '#0f2540';
    ctx.font = '800 32px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText((ticket.toPlace || '目的地').slice(0, 8), 342, 114);

    // 网格信息
    const cols = [
      { label: 'DATE / 日期', val: ticket.date || '-' },
      { label: 'TIME / 起飞', val: ticket.time || '-' },
      { label: 'SEAT & GATE / 座位登机口', val: (ticket.seatOrGate || '待定').slice(0, 18) },
    ];
    cols.forEach((col, i) => {
      const cx = 28 + i * 165;
      ctx.fillStyle = '#64748b';
      ctx.font = '600 12px "PingFang SC", sans-serif';
      ctx.fillText(col.label, cx, 160);
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 17px "PingFang SC", sans-serif';
      ctx.fillText(col.val, cx, 184);
    });

    ctx.fillStyle = '#475569';
    ctx.font = '600 14px "PingFang SC", sans-serif';
    ctx.fillText(`PASSENGER: ${ticket.passenger || 'TRAVELER'}   ·   ¥ ${Number(ticket.price || 0).toFixed(0)}`, 28, 226);

    // 副券区
    ctx.fillStyle = '#0f3d6e';
    ctx.font = '700 16px "PingFang SC", sans-serif';
    ctx.fillText(ticket.code || 'FLIGHT', stubX + 20, 96);
    ctx.fillStyle = '#475569';
    ctx.font = '600 13px "PingFang SC", sans-serif';
    ctx.fillText(`${ticket.date || ''}`, stubX + 20, 122);
    ctx.fillText(`${(ticket.fromPlace || '').slice(0, 5)} → ${(ticket.toPlace || '').slice(0, 5)}`, stubX + 20, 146);
    drawBarcode(ctx, stubX + 18, 174, 176, 52, ticket.id + ticket.fromPlace + ticket.toPlace, '#0f2540');
    drawStamp(ctx, stubX - 58, 206, 30, 'AIR', 'BOARDED', '#0369a1');
  } else if (ticket.kind === 'hotel') {
    // 精品酒店房卡 / 入住凭证拟物卡（暖棕古铜金 + 奶油亚麻纸质感）
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    const bgGrad = ctx.createLinearGradient(0, 0, w, h);
    bgGrad.addColorStop(0, '#fffdf8');
    bgGrad.addColorStop(0.6, '#fcf6eb');
    bgGrad.addColorStop(1, '#f4e8d4');
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.strokeStyle = '#c89b62';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 顶部古铜金深棕饰带
    ctx.save();
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    ctx.clip();
    const topGrad = ctx.createLinearGradient(0, 0, w, 0);
    topGrad.addColorStop(0, '#3a2618');
    topGrad.addColorStop(0.68, '#5a3a22');
    topGrad.addColorStop(1, '#b68242');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, w, 54);
    ctx.restore();

    // 计算入住晚数
    let nights = 0;
    if (ticket.date && ticket.endDate) {
      const ms = Date.parse(`${ticket.endDate}T00:00:00Z`) - Date.parse(`${ticket.date}T00:00:00Z`);
      if (Number.isFinite(ms) && ms > 0) nights = Math.round(ms / 86400000);
    }

    ctx.fillStyle = '#f8e6c8';
    ctx.font = '800 17px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('HOTEL STAY · 酒店入住凭证', 26, 34);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fff9ee';
    ctx.font = '700 15px "PingFang SC", sans-serif';
    ctx.fillText(nights > 0 ? `${nights} NIGHTS · 共 ${nights} 晚` : (ticket.fromPlace || 'HOTEL'), w - 26, 34);
    ctx.textAlign = 'left';

    // 右侧房卡副区虚线
    const stubX = w - 215;
    ctx.strokeStyle = '#d9c2a3';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 5]);
    ctx.beginPath(); ctx.moveTo(stubX, 64); ctx.lineTo(stubX, h - 14); ctx.stroke();
    ctx.setLineDash([]);

    // 酒店全名与城市标签
    const hotelTitle = (ticket.toPlace || ticket.fromPlace || '精品酒店').slice(0, 18);
    ctx.fillStyle = '#2c1d12';
    ctx.font = hotelTitle.length > 12 ? '800 24px "PingFang SC", "Microsoft YaHei", sans-serif' : '800 28px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(hotelTitle, 28, 98);

    if (ticket.fromPlace && ticket.fromPlace !== ticket.toPlace) {
      ctx.fillStyle = '#8b5e34';
      ctx.font = '600 14px "PingFang SC", sans-serif';
      ctx.fillText(`📍 ${ticket.fromPlace.slice(0, 26)}`, 28, 124);
    }

    // 入住 / 离店日期卡片条
    drawRoundedRect(ctx, 28, 138, stubX - 54, 52, 10);
    ctx.fillStyle = 'rgba(182, 130, 66, 0.1)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(182, 130, 66, 0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#7c5d41';
    ctx.font = '600 11px "PingFang SC", sans-serif';
    ctx.fillText('CHECK-IN 入住', 42, 156);
    ctx.fillText('CHECK-OUT 离店', 228, 156);
    ctx.fillStyle = '#2c1d12';
    ctx.font = '700 16px "PingFang SC", sans-serif';
    ctx.fillText(ticket.date || '待定', 42, 179);
    ctx.fillText(ticket.endDate || (nights > 0 ? '' : '次日'), 228, 179);
    ctx.fillStyle = '#b68242';
    ctx.font = '700 14px sans-serif';
    ctx.fillText('──▶', 176, 178);

    // 房型与入住人
    ctx.fillStyle = '#4a3525';
    ctx.font = '600 14px "PingFang SC", sans-serif';
    ctx.fillText((ticket.seatOrGate || '标准客房').slice(0, 28), 28, 214);
    ctx.fillStyle = '#7c6552';
    ctx.font = '500 13px "PingFang SC", sans-serif';
    ctx.fillText([ticket.passenger ? `入住人：${ticket.passenger}` : '', ticket.code ? `单号：${ticket.code}` : '', ticket.note].filter(Boolean).join(' · ').slice(0, 38) || '周游地图 · 住宿珍藏', 28, 236);

    // 右侧房费与条码
    ctx.fillStyle = '#8b5e34';
    ctx.font = '600 12px "PingFang SC", sans-serif';
    ctx.fillText('TOTAL STAY / 房费', stubX + 20, 90);
    ctx.fillStyle = '#b45309';
    ctx.font = '800 28px "PingFang SC", sans-serif';
    ctx.fillText(`¥ ${Number(ticket.price || 0).toFixed(0)}`, stubX + 20, 126);
    if (ticket.time) {
      ctx.fillStyle = '#6b5340';
      ctx.font = '600 12px "PingFang SC", sans-serif';
      ctx.fillText(`${ticket.time} 后办理入住`, stubX + 20, 150);
    }
    drawBarcode(ctx, stubX + 18, 174, 176, 50, ticket.id + ticket.toPlace + ticket.date, '#3a2618');
    drawStamp(ctx, stubX - 58, 206, 30, 'HOTEL', 'CHECK-IN', '#b45309');
  } else if (ticket.kind === 'toll') {
    // 高速过路费机打热敏票
    drawRoundedRect(ctx, 0, 0, w, h, 10);
    ctx.fillStyle = '#fbf7ee';
    ctx.fill();
    ctx.strokeStyle = '#d9ccb6';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 顶部与底部锯齿纹装饰
    ctx.fillStyle = '#b45309';
    ctx.fillRect(0, 0, w, 8);
    ctx.fillStyle = '#92400e';
    ctx.textAlign = 'center';
    ctx.font = '800 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('公路车辆通行费电子票据 · 高速过路费', w / 2, 42);
    ctx.strokeStyle = '#c8b496';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(28, 58); ctx.lineTo(w - 28, 58); ctx.stroke();
    ctx.setLineDash([]);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#3b2f24';
    ctx.font = '600 16px "Courier New", "PingFang SC", monospace';
    ctx.fillText(`入口收费站：${ticket.fromPlace || '未填写'}`, 34, 94);
    ctx.fillText(`出口收费站：${ticket.toPlace || '未填写'}`, 34, 124);
    ctx.fillText(`通行路段：  ${ticket.code || '高速公路'}`, 34, 154);
    ctx.fillText(`日期 / 车型：${ticket.date || '-'} ${ticket.time || ''}  ${ticket.seatOrGate || '一型客车'}`, 34, 184);
    ctx.fillText(`车牌 / 备注：${[ticket.passenger, ticket.note].filter(Boolean).join(' · ') || 'ETC 自动扣费'}`, 34, 214);

    // 右侧金额框
    drawRoundedRect(ctx, w - 220, 78, 186, 84, 12);
    ctx.fillStyle = 'rgba(217, 119, 6, 0.1)';
    ctx.fill();
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#92400e';
    ctx.font = '600 13px "PingFang SC", sans-serif';
    ctx.fillText('实付通行费', w - 127, 102);
    ctx.fillStyle = '#b45309';
    ctx.font = '800 28px "PingFang SC", sans-serif';
    ctx.fillText(`¥ ${Number(ticket.price || 0).toFixed(2)}`, w - 127, 140);

    drawStamp(ctx, w - 115, 206, 32, '高速通行', '已核销', '#c2410c');
  } else {
    // 大巴 / 轮渡 / 景点票根
    const accent = TICKET_KIND_META[ticket.kind].routeColor;
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    ctx.fillStyle = '#fffdf8';
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    drawRoundedRect(ctx, 0, 0, w, h, 18);
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 16, h);
    ctx.restore();

    ctx.fillStyle = '#f6efe4';
    ctx.beginPath(); ctx.arc(w - 190, 0, 11, 0, Math.PI); ctx.fill();
    ctx.beginPath(); ctx.arc(w - 190, h, 11, Math.PI, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#d6d3d1';
    ctx.setLineDash([5, 5]);
    ctx.beginPath(); ctx.moveTo(w - 190, 16); ctx.lineTo(w - 190, h - 16); ctx.stroke();
    ctx.setLineDash([]);

    const meta = TICKET_KIND_META[ticket.kind];
    ctx.fillStyle = accent;
    ctx.font = '700 16px "PingFang SC", sans-serif';
    ctx.fillText(`${meta.icon}  ${meta.label}`, 36, 40);

    ctx.fillStyle = '#1f2937';
    ctx.font = '800 30px "PingFang SC", sans-serif';
    const routeTitle = ticket.kind === 'ticket'
      ? (ticket.toPlace || ticket.fromPlace || '景点票根')
      : `${ticket.fromPlace || '出发'} → ${ticket.toPlace || '到达'}`;
    ctx.fillText(routeTitle.slice(0, 18), 36, 98);

    ctx.fillStyle = '#4b5563';
    ctx.font = '600 17px "PingFang SC", sans-serif';
    ctx.fillText(`${ticket.date || '-'} ${ticket.time || ''}   ${ticket.code || ''}`, 36, 142);
    ctx.fillText(ticket.seatOrGate || ticket.note || '周游票夹 · 出行留念', 36, 178);

    ctx.fillStyle = accent;
    ctx.font = '800 24px "PingFang SC", sans-serif';
    ctx.fillText(`¥ ${Number(ticket.price || 0).toFixed(1)}`, 36, 224);

    drawBarcode(ctx, w - 170, 168, 146, 52, ticket.id + ticket.toPlace, '#1f2937');
    drawStamp(ctx, w - 98, 96, 32, '周游票根', meta.shortLabel, accent);
  }

  ctx.restore();
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('图片生成失败'));
    }, 'image/png');
  });
}

/** 导出单张高清拟物票据 PNG */
export async function renderSingleTicketPng(ticket: TravelTicket): Promise<{ blob: Blob; dataUrl: string }> {
  const scale = 2;
  const pad = 28;
  const cardW = 760;
  const cardH = 260;
  const canvas = document.createElement('canvas');
  canvas.width = (cardW + pad * 2) * scale;
  canvas.height = (cardH + pad * 2 + 34) * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);

  ctx.fillStyle = '#f6efe4';
  ctx.fillRect(0, 0, cardW + pad * 2, cardH + pad * 2 + 34);

  // 卡片柔和投影
  ctx.save();
  ctx.shadowColor = 'rgba(30, 20, 12, 0.14)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  drawTicketCardOnCanvas(ctx, ticket, pad, pad, cardW, cardH);
  ctx.restore();

  // 底部落款
  ctx.fillStyle = '#8a7a6a';
  ctx.font = '500 13px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  const footer = `周游地图 · 出行票夹${ticket.tripLabel ? ` · ${ticket.tripLabel}` : ''}`;
  ctx.fillText(footer, (cardW + pad * 2) / 2, cardH + pad + 26);

  const blob = await canvasToBlob(canvas);
  return { blob, dataUrl: canvas.toDataURL('image/png') };
}

/** 导出整次出行票夹合集长图 PNG */
export async function renderTripTicketCollagePng(tripTitle: string, tickets: TravelTicket[]): Promise<{ blob: Blob; dataUrl: string }> {
  const ordered = [...tickets].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const scale = 2;
  const pad = 34;
  const cardW = 760;
  const cardH = 260;
  const gap = 24;
  const headerH = 128;
  const footerH = 56;
  const totalW = cardW + pad * 2;
  const totalH = headerH + ordered.length * cardH + Math.max(0, ordered.length - 1) * gap + footerH + pad;

  const canvas = document.createElement('canvas');
  canvas.width = totalW * scale;
  canvas.height = totalH * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);

  // 手账纸纹底色
  ctx.fillStyle = '#f6efe4';
  ctx.fillRect(0, 0, totalW, totalH);
  ctx.strokeStyle = 'rgba(180, 156, 126, 0.14)';
  ctx.lineWidth = 1;
  for (let gx = 0; gx < totalW; gx += 28) {
    ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, totalH); ctx.stroke();
  }
  for (let gy = 0; gy < totalH; gy += 28) {
    ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(totalW, gy); ctx.stroke();
  }

  // 顶部标题与统计
  const totalPrice = ordered.reduce((sum, item) => sum + (Number(item.price) || 0), 0);
  const segments = extractRouteSegments(ordered);
  const totalKm = segments.reduce((sum, s) => sum + s.distanceKm, 0);
  const dates = ordered.map((t) => t.date).filter(Boolean).sort();
  const dateRange = dates.length > 1 ? `${dates[0]} — ${dates[dates.length - 1]}` : (dates[0] || '');

  ctx.fillStyle = '#2d231c';
  ctx.font = '800 30px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`🎫 ${tripTitle || '我的出行票夹'}`, pad, 56);
  ctx.fillStyle = '#7c6a58';
  ctx.font = '600 16px "PingFang SC", "Microsoft YaHei", sans-serif';
  const summaryParts = [
    dateRange,
    `${ordered.length} 张票据`,
    `合计 ¥${totalPrice.toFixed(1)}`,
    totalKm > 0 ? `约 ${totalKm} km` : '',
  ].filter(Boolean);
  ctx.fillText(summaryParts.join('  ·  '), pad, 92);

  // 逐张绘制拟物票据
  ordered.forEach((ticket, index) => {
    const cy = headerH + index * (cardH + gap);
    ctx.save();
    ctx.shadowColor = 'rgba(30, 20, 12, 0.12)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    drawTicketCardOnCanvas(ctx, ticket, pad, cy, cardW, cardH);
    ctx.restore();
  });

  ctx.fillStyle = '#8b7b6b';
  ctx.textAlign = 'center';
  ctx.font = '500 14px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('周游地图 · 一页规划远方，一生点亮周游', totalW / 2, totalH - 24);

  const blob = await canvasToBlob(canvas);
  return { blob, dataUrl: canvas.toDataURL('image/png') };
}

/** 导出基于票据生成的「出行路线图海报」PNG */
export async function renderTripRouteMapPng(tripTitle: string, tickets: TravelTicket[]): Promise<{ blob: Blob; dataUrl: string }> {
  const segments = extractRouteSegments(tickets);
  const scale = 2;
  const W = 900;
  const mapH = 540;
  const listH = Math.max(170, 92 + segments.length * 46);
  const H = 116 + mapH + listH + 46;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);

  // 深色暖琥珀复古航海图背景
  const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
  bgGrad.addColorStop(0, '#1e1915');
  bgGrad.addColorStop(1, '#29211b');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  const totalPrice = tickets.reduce((sum, item) => sum + (Number(item.price) || 0), 0);
  const totalKm = segments.reduce((sum, s) => sum + s.distanceKm, 0);
  const cityChain: string[] = [];
  for (const seg of segments) {
    if (cityChain[cityChain.length - 1] !== seg.from.cityName) cityChain.push(seg.from.cityName);
    if (cityChain[cityChain.length - 1] !== seg.to.cityName) cityChain.push(seg.to.cityName);
  }

  // 头部
  ctx.fillStyle = '#f6e7d4';
  ctx.font = '800 28px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`🗺️ ${tripTitle || '出行路线图'}`, 36, 52);
  ctx.fillStyle = '#c8a982';
  ctx.font = '600 15px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(
    `${cityChain.join(' → ') || '已记录票据路线'}  ·  ${segments.length} 程  ·  约 ${totalKm} km  ·  ¥${totalPrice.toFixed(1)}`,
    36,
    84,
  );

  // 地图画布区域（使用真实离线中国行政区划底图，柔和浅蓝水面 + 暖羊皮纸陆地）
  const mx = 36;
  const my = 108;
  const mw = W - 72;
  const mh = mapH;
  drawRoundedRect(ctx, mx, my, mw, mh, 20);
  const oceanGrad = ctx.createLinearGradient(mx, my, mx, my + mh);
  oceanGrad.addColorStop(0, '#e7f2fa');
  oceanGrad.addColorStop(1, '#f3f8fc');
  ctx.fillStyle = oceanGrad;
  ctx.fill();
  ctx.strokeStyle = 'rgba(186, 165, 146, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.save();
  drawRoundedRect(ctx, mx, my, mw, mh, 20);
  ctx.clip();

  // 计算保持真实长宽比的坐标投影
  const allCoords = segments.flatMap((s) => [s.from.coord, s.to.coord]);
  const lngs = allCoords.map((c) => c[0]);
  const lats = allCoords.map((c) => c[1]);
  const rawMinLng = allCoords.length > 0 ? Math.min(...lngs) : 100;
  const rawMaxLng = allCoords.length > 0 ? Math.max(...lngs) : 120;
  const rawMinLat = allCoords.length > 0 ? Math.min(...lats) : 24;
  const rawMaxLat = allCoords.length > 0 ? Math.max(...lats) : 40;
  const midLat = (rawMinLat + rawMaxLat) / 2;
  const cosLat = Math.max(0.45, Math.cos((midLat * Math.PI) / 180));
  let spanLng = Math.max(4.8, (rawMaxLng - rawMinLng) * 1.48);
  let spanLat = Math.max(3.2, (rawMaxLat - rawMinLat) * 1.56);
  const targetRatio = mw / mh;
  const currentRatio = (spanLng * cosLat) / spanLat;
  if (currentRatio > targetRatio) {
    spanLat = (spanLng * cosLat) / targetRatio;
  } else {
    spanLng = (spanLat * targetRatio) / cosLat;
  }
  const centerLng = (rawMinLng + rawMaxLng) / 2;
  const centerLat = (rawMinLat + rawMaxLat) / 2;
  const minLng = centerLng - spanLng / 2;
  const maxLng = centerLng + spanLng / 2;
  const minLat = centerLat - spanLat / 2;
  const maxLat = centerLat + spanLat / 2;

  const project = ([lng, lat]: [number, number]): [number, number] => {
    const px = mx + ((lng - minLng) / (maxLng - minLng)) * mw;
    const py = my + mh - ((lat - minLat) / (maxLat - minLat)) * mh;
    return [px, py];
  };

  // 绘制真实中国省 + 地级市两级矢量底图
  const chinaGeo = await loadNationalMap().catch(() => null);
  if (chinaGeo) {
    const traceRings = (rings: number[][][], fill: boolean, stroke: boolean) => {
      for (const ring of rings) {
        if (ring.length < 3) continue;
        const step = ring.length > 260 ? 3 : ring.length > 100 ? 2 : 1;
        ctx.beginPath();
        for (let i = 0; i < ring.length; i += step) {
          const [px, py] = project([ring[i][0], ring[i][1]]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        if (fill) ctx.fill();
        if (stroke) ctx.stroke();
      }
    };
    const drawGeo = (geo: typeof chinaGeo, fill: boolean, stroke: boolean) => {
      for (const feature of geo.features) {
        const { type, coordinates } = feature.geometry;
        if (type === 'Polygon') {
          traceRings(coordinates as number[][][], fill, stroke);
        } else {
          for (const poly of coordinates as number[][][][]) {
            traceRings(poly, fill, stroke);
          }
        }
      }
    };

    // 1. 省级陆地底色
    ctx.fillStyle = '#fffcf6';
    ctx.lineJoin = 'round';
    drawGeo(chinaGeo, true, false);

    // 2. 自动加载视口内省份的地级市边界
    const padLng = spanLng * 0.28;
    const padLat = spanLat * 0.32;
    const provCodes = chinaGeo.features
      .filter((f) => {
        const c = f.properties.center ?? f.properties.centroid;
        return c && c.length >= 2
          && c[0] >= minLng - padLng && c[0] <= maxLng + padLng
          && c[1] >= minLat - padLat && c[1] <= maxLat + padLat;
      })
      .map((f) => String(f.properties.adcode))
      .filter((code) => /^\d{6}$/.test(code) && code !== '100000')
      .slice(0, 14);
    const cityGeos = (await Promise.all(provCodes.map((code) => loadProvinceMap(code).catch(() => null)))).filter(Boolean);
    ctx.strokeStyle = '#e5d9cb';
    ctx.lineWidth = 0.75;
    for (const cGeo of cityGeos) {
      if (cGeo) drawGeo(cGeo, false, true);
    }

    // 3. 省级主边界
    ctx.strokeStyle = '#cbb7a1';
    ctx.lineWidth = 1.25;
    drawGeo(chinaGeo, false, true);
  }

  // 绘制每一段轨迹
  segments.forEach((seg, idx) => {
    const [x1, y1] = project(seg.from.coord);
    const [x2, y2] = project(seg.to.coord);
    const color = TICKET_KIND_META[seg.ticket.kind].routeColor;
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy) || 1;
    const curveFactor = seg.ticket.kind === 'flight' ? 0.24 : 0.14;
    const sign = idx % 2 === 0 ? -1 : 1;
    const ctrlX = midX + (-dy / dist) * dist * curveFactor * sign;
    const ctrlY = midY + (dx / dist) * dist * curveFactor * sign;

    // 柔和白边 + 彩色轨迹线
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = seg.ticket.kind === 'flight' ? 5.2 : 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(ctrlX, ctrlY, x2, y2);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = seg.ticket.kind === 'flight' ? 3 : 3.6;
    if (seg.ticket.kind === 'flight') ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(ctrlX, ctrlY, x2, y2);
    ctx.stroke();
    ctx.restore();

    // 曲线中点浅色徽章
    if (dist >= 46) {
      const bx = 0.25 * x1 + 0.5 * ctrlX + 0.25 * x2;
      const by = 0.25 * y1 + 0.5 * ctrlY + 0.25 * y2;
      const rawCode = seg.ticket.code || `${seg.distanceKm}km`;
      const badgeText = `${TICKET_KIND_META[seg.ticket.kind].icon} ${rawCode.length > 9 ? `${rawCode.slice(0, 8)}…` : rawCode}`;
      ctx.font = '700 12px "PingFang SC", sans-serif';
      const tw = ctx.measureText(badgeText).width + 18;
      drawRoundedRect(ctx, bx - tw / 2, by - 13, tw, 26, 13);
      ctx.fillStyle = 'rgba(255, 252, 247, 0.95)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#2a221d';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, bx, by);
    }
  });

  // 绘制城市节点
  const uniqueNodes = new Map<string, { name: string; coord: [number, number]; order: number }>();
  let orderNo = 1;
  for (const seg of segments) {
    if (!uniqueNodes.has(seg.from.cityName)) uniqueNodes.set(seg.from.cityName, { name: seg.from.cityName, coord: seg.from.coord, order: orderNo++ });
    if (!uniqueNodes.has(seg.to.cityName)) uniqueNodes.set(seg.to.cityName, { name: seg.to.cityName, coord: seg.to.coord, order: orderNo++ });
  }
  for (const node of uniqueNodes.values()) {
    const [nx, ny] = project(node.coord);
    ctx.beginPath();
    ctx.arc(nx, ny, 11, 0, Math.PI * 2);
    ctx.fillStyle = '#dc563c';
    ctx.fill();
    ctx.strokeStyle = '#fffcf6';
    ctx.lineWidth = 2.6;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 11px sans-serif';
    ctx.fillText(String(node.order), nx, ny + 0.5);

    ctx.font = '800 15px "PingFang SC", sans-serif';
    ctx.strokeStyle = '#fffcf6';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.strokeText(node.name, nx, ny - 21);
    ctx.fillStyle = '#26201c';
    ctx.fillText(node.name, nx, ny - 21);
  }
  ctx.restore();

  // 底部逐程时间轴明细
  const listTop = my + mh + 26;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#e2a452';
  ctx.font = '700 16px "PingFang SC", sans-serif';
  ctx.fillText('行程票据明细', 36, listTop + 14);

  segments.forEach((seg, idx) => {
    const ry = listTop + 48 + idx * 44;
    const meta = TICKET_KIND_META[seg.ticket.kind];
    drawRoundedRect(ctx, 36, ry - 24, W - 72, 36, 10);
    ctx.fillStyle = 'rgba(255, 245, 232, 0.06)';
    ctx.fill();
    ctx.fillStyle = '#f5e8d8';
    ctx.font = '600 14px "PingFang SC", sans-serif';
    ctx.fillText(
      `${idx + 1}. ${meta.icon} ${seg.ticket.fromPlace} → ${seg.ticket.toPlace}   ${seg.ticket.code ? `(${seg.ticket.code})` : ''}`,
      50,
      ry,
    );
    ctx.textAlign = 'right';
    ctx.fillStyle = '#d4b48c';
    ctx.fillText(
      `${seg.ticket.date}  ·  约 ${seg.distanceKm} km  ·  ¥${Number(seg.ticket.price || 0).toFixed(1)}`,
      W - 50,
      ry,
    );
    ctx.textAlign = 'left';
  });

  ctx.fillStyle = '#9c8872';
  ctx.textAlign = 'center';
  ctx.font = '500 13px "PingFang SC", sans-serif';
  ctx.fillText('周游地图 · 出行票夹自动生成路线图', W / 2, H - 18);

  const blob = await canvasToBlob(canvas);
  return { blob, dataUrl: canvas.toDataURL('image/png') };
}
