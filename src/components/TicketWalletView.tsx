import { useEffect, useMemo, useRef, useState } from 'react';
import type { AdministrativeGeoJSON, Journey } from '../types';
import type { BookingRecord } from '../planner-types';
import { getCachedNationalMap, getCachedProvinceMap, loadNationalMap, loadProvinceMap } from '../map-data';
import { createLocalId, currency, downloadBlob, localDay } from '../utils';
import { plannerApi } from '../planner-api';
import {
  TICKET_KINDS,
  TICKET_KIND_META,
  extractRouteSegments,
  loadTicketsFromStorage,
  renderSingleTicketPng,
  renderTripRouteMapPng,
  renderTripTicketCollagePng,
  saveTicketsToStorage,
  type TicketKind,
  type TravelTicket,
} from '../ticket-wallet';
import ThemedDatePicker from './ThemedDatePicker';
import ThemedSelect from './ThemedSelect';
import { useI18n } from '../i18n';

interface TicketWalletViewProps {
  trips: Journey[];
  initialTripId?: string | null;
  lockedTripId?: string | null;
  compactMode?: boolean;
  readOnlyGallery?: boolean;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

interface ExportPreview {
  title: string;
  fileName: string;
  dataUrl: string;
  blob: Blob;
}

interface BatchScanItem {
  id: string;
  fileName: string;
  previewUrl: string;
  file?: File;
  status: 'pending' | 'scanning' | 'ready' | 'error';
  stageText?: string;
  error?: string;
  selected: boolean;
  draft?: Omit<TravelTicket, 'id' | 'createdAt'>;
  badges?: string[];
  providerLabel?: string;
}

const MAX_BATCH_UPLOAD_COUNT = 20;

async function compressTicketImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('票据图片处理失败');
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
      reader.readAsDataURL(blob);
    });
  } finally {
    bitmap.close();
  }
}

function bookingToTicketDraft(
  booking: BookingRecord,
  base: Omit<TravelTicket, 'id' | 'createdAt'>,
): { draft: Omit<TravelTicket, 'id' | 'createdAt'>; badges: string[] } {
  const nextKind: TicketKind = booking.kind === 'flight'
    ? 'flight'
    : booking.kind === 'hotel'
      ? 'hotel'
      : booking.kind === 'ticket'
        ? 'ticket'
        : 'train';
  const nextFrom = booking.kind === 'hotel'
    ? (booking.city || booking.fromLocation || '')
    : (booking.fromLocation || booking.city || '');
  const nextTo = booking.kind === 'hotel'
    ? (booking.hotelName || booking.title || booking.toLocation || '')
    : (booking.toLocation || (booking.kind === 'ticket' ? booking.title : '') || '');
  const parsedPrice = booking.amountYuan != null && Number.isFinite(booking.amountYuan) && booking.amountYuan >= 0
    ? booking.amountYuan
    : base.price;

  const draft: Omit<TravelTicket, 'id' | 'createdAt'> = {
    ...base,
    kind: nextKind,
    fromPlace: nextFrom || base.fromPlace,
    toPlace: nextTo || base.toPlace,
    date: booking.date || base.date,
    endDate: booking.endDate || base.endDate || '',
    time: booking.startTime || (nextKind === 'hotel' ? '' : base.time),
    arriveTime: booking.endTime || base.arriveTime,
    code: booking.code || base.code,
    seatOrGate: booking.seatOrRoom || base.seatOrGate,
    price: parsedPrice,
    note: booking.note || base.note,
  };

  const badges: string[] = [];
  if (nextKind === 'hotel') {
    if (nextTo) badges.push(nextTo);
    if (nextFrom) badges.push(nextFrom);
    if (booking.date) badges.push(booking.endDate ? `${booking.date} → ${booking.endDate}` : `${booking.date} 入住`);
    if (booking.amountYuan != null && Number.isFinite(booking.amountYuan)) badges.push(`¥${booking.amountYuan}`);
    if (booking.seatOrRoom) badges.push(booking.seatOrRoom);
  } else {
    if (booking.code) badges.push(booking.code);
    if (nextFrom || nextTo) badges.push([nextFrom, nextTo].filter(Boolean).join(' → '));
    if (booking.date) badges.push(booking.startTime ? `${booking.date} ${booking.startTime}` : booking.date);
    else if (booking.startTime) badges.push(booking.startTime);
    if (booking.amountYuan != null && Number.isFinite(booking.amountYuan)) badges.push(`¥${booking.amountYuan}`);
    if (booking.seatOrRoom) badges.push(booking.seatOrRoom);
  }

  return { draft, badges };
}

function formatBatchItemTitle(item: BatchScanItem): string {
  const d = item.draft;
  if (!d) return item.fileName || '票据图片';
  if (d.kind === 'hotel') {
    return d.toPlace || d.fromPlace || item.fileName || '酒店订单';
  }
  if (d.kind === 'ticket') {
    return d.toPlace || d.fromPlace || item.fileName || '景点门票';
  }
  const route = [d.fromPlace, d.toPlace].filter(Boolean).join(' → ');
  if (route && d.code) return `${route} · ${d.code}`;
  return route || d.code || item.fileName || '出行票据';
}

/** 定制矢量图标（替代系统彩色 emoji，确保跨平台风格统一精致） */
function TicketSvgIcon({ name, size = 16 }: { name: 'ticket' | 'route' | 'download' | 'plus' | 'train' | 'flight' | 'hotel' | 'toll' | 'bus' | 'ferry' | 'stub' | 'collage' | 'scan' | 'camera' | 'swap' | 'check' | 'alert'; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.85, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  switch (name) {
    case 'ticket':
      return <svg {...common}><path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2.2a1.8 1.8 0 0 0 0 3.6V16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2.2a1.8 1.8 0 0 0 0-3.6V8Z" /><path d="M14.5 6.5v11" strokeDasharray="2.5 2.5" /></svg>;
    case 'route':
      return <svg {...common}><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="6" r="2.5" /><path d="M8.5 18H13a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h4.5" /></svg>;
    case 'download':
      return <svg {...common}><path d="M12 4v11" /><path d="m7.5 11.5 4.5 4.5 4.5-4.5" /><path d="M4 19h16" /></svg>;
    case 'collage':
      return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M3 10h18M9 10v10" /></svg>;
    case 'plus':
      return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>;
    case 'train':
      return <svg {...common}><rect x="5" y="3" width="14" height="14" rx="3" /><path d="M5 10h14M9 14h.01M15 14h.01M8 17l-2 4M16 17l2 4" /></svg>;
    case 'flight':
      return <svg {...common}><path d="M17.8 19.2 16 11l3.5-3.5a1.5 1.5 0 0 0-2.1-2.1L14 8.8 5.8 7 4 8.8l6.2 3.1-2.8 2.8-2.6-.5-1.3 1.3 3.4 1.8 1.8 3.4 1.3-1.3-.5-2.6 2.8-2.8 3.1 6.2Z" /></svg>;
    case 'hotel':
      return <svg {...common}><path d="M4 20V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14" /><path d="M2 20h20M9 20v-4h6v4M8 8h2M14 8h2M8 12h2M14 12h2" /></svg>;
    case 'toll':
      return <svg {...common}><path d="M4 19 8 5h8l4 14" /><path d="M12 7v3m0 4v3" /></svg>;
    case 'bus':
      return <svg {...common}><rect x="4" y="4" width="16" height="13" rx="2.5" /><path d="M4 11h16M7 17v2M17 17v2M8 14h.01M16 14h.01" /></svg>;
    case 'ferry':
      return <svg {...common}><path d="M3 17l2-7h14l2 7" /><path d="M7 10V6h10v4" /><path d="M2 20c2 1 4 1 6 0s4-1 6 0 4 1 6 0" /></svg>;
    case 'scan':
      return <svg {...common}><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M4 16v2a2 2 0 0 0 2 2h2M16 20h2a2 2 0 0 0 2-2v-2" /><path d="M5 12h14" /></svg>;
    case 'camera':
      return <svg {...common}><path d="M4 8a2 2 0 0 1 2-2h2.2l1.2-1.6A1.5 1.5 0 0 1 10.6 4h2.8a1.5 1.5 0 0 1 1.2.6L15.8 6H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z" /><circle cx="12" cy="12.5" r="3.2" /></svg>;
    case 'swap':
      return <svg {...common}><path d="M7 8h10l-3-3M17 16H7l3 3" /></svg>;
    case 'check':
      return <svg {...common}><path d="m5 12.5 4.2 4.2L19 7" /></svg>;
    case 'alert':
      return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 8v4.5M12 16h.01" /></svg>;
    case 'stub':
    default:
      return <svg {...common}><rect x="4" y="5" width="16" height="14" rx="2" /><path d="M9 5v14" strokeDasharray="2 2" /></svg>;
  }
}

/** 精致的手账票夹口袋插画（用于手账卡片封面，皮革/牛皮纸口袋里探出高铁磁票与航空登机牌） */
export function TicketWalletHeroArt({ className = 'ticket-hero-art' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 148 112" width="148" height="112" aria-hidden="true">
      <defs>
        <linearGradient id="zyPocketBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#352920" />
          <stop offset="100%" stopColor="#1e1712" />
        </linearGradient>
        <linearGradient id="zyPocketLeather" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#9c6642" />
          <stop offset="100%" stopColor="#6c4329" />
        </linearGradient>
        <linearGradient id="zyTicketCardA" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#93cbf7" />
          <stop offset="62%" stopColor="#e3f2fd" />
          <stop offset="100%" stopColor="#f6cddc" />
        </linearGradient>
        <linearGradient id="zyTicketCardB" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#184a83" />
          <stop offset="72%" stopColor="#266cb5" />
          <stop offset="100%" stopColor="#d99f43" />
        </linearGradient>
      </defs>
      {/* 暖夜背景底框 */}
      <rect x="0" y="0" width="148" height="112" rx="16" fill="url(#zyPocketBg)" />
      {/* 星点与航线点缀 */}
      <circle cx="20" cy="20" r="1.4" fill="#f3cfa0" opacity="0.7" />
      <circle cx="128" cy="18" r="1.8" fill="#f3cfa0" opacity="0.6" />
      <path d="M16 32 Q 74 8 134 28" fill="none" stroke="rgba(243,207,160,0.22)" strokeWidth="1.2" strokeDasharray="3 3" />

      {/* 后层：航空登机牌 */}
      <g transform="translate(46 16) rotate(9)">
        <rect x="0" y="0" width="84" height="52" rx="7" fill="#fffdf8" stroke="rgba(160,130,96,0.35)" strokeWidth="1" />
        <path d="M0 7a7 7 0 0 1 7-7h70a7 7 0 0 1 7 7v7H0Z" fill="url(#zyTicketCardB)" />
        <rect x="8" y="21" width="28" height="4.5" rx="2.2" fill="#21374f" opacity="0.78" />
        <rect x="8" y="30" width="40" height="3" rx="1.5" fill="#7c8b9c" opacity="0.5" />
        <line x1="60" y1="17" x2="60" y2="48" stroke="#cbd5e1" strokeWidth="1.1" strokeDasharray="2.5 2.5" />
        <rect x="66" y="22" width="11" height="18" rx="1.5" fill="#21374f" opacity="0.45" />
      </g>

      {/* 前层：经典蓝粉高铁磁票 */}
      <g transform="translate(18 24) rotate(-6)">
        <rect x="0" y="0" width="90" height="54" rx="8" fill="url(#zyTicketCardA)" stroke="rgba(96,154,209,0.7)" strokeWidth="1.1" />
        <rect x="0" y="40" width="90" height="14" fill="rgba(42,114,181,0.14)" />
        <circle cx="0" cy="31" r="4" fill="#292019" />
        <circle cx="90" cy="31" r="4" fill="#292019" />
        <rect x="10" y="12" width="21" height="5.5" rx="2.7" fill="#18324d" opacity="0.85" />
        <rect x="59" y="12" width="21" height="5.5" rx="2.7" fill="#18324d" opacity="0.85" />
        <path d="M35 15h19l-3.8-2.8" fill="none" stroke="#1b5fa8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="10" y="25" width="32" height="3.8" rx="1.9" fill="#c0392b" opacity="0.75" />
        <circle cx="70" cy="30" r="8.5" fill="none" stroke="#c93b3b" strokeWidth="1.3" opacity="0.72" />
      </g>

      {/* 底部皮革票夹口袋（含缝线与半圆指槽） */}
      <path d="M12 62 H54 C58 72 90 72 94 62 H136 V96 C136 101 132 105 127 105 H21 C16 105 12 101 12 96 Z" fill="url(#zyPocketLeather)" />
      <path d="M17 66 H51 C57 77 91 77 97 66 H131 V95 C131 98 128.5 100 125.5 100 H22.5 C19.5 100 17 98 17 95 Z" fill="none" stroke="rgba(255,236,210,0.34)" strokeWidth="1.1" strokeDasharray="3.5 3" />
      <circle cx="74" cy="87" r="3.2" fill="#eab676" opacity="0.85" />
    </svg>
  );
}

/** 实时高清拟物票据预览组件：无需点导出，直接在页面内呈现真实票据图像 */
export function LiveSkeuoTicketImage({
  ticket,
  onClick,
}: {
  ticket: TravelTicket;
  onClick?: () => void;
}) {
  const [src, setSrc] = useState<string>('');
  const ticketKey = `${ticket.id}|${ticket.kind}|${ticket.fromPlace}|${ticket.toPlace}|${ticket.date}|${ticket.endDate || ''}|${ticket.time}|${ticket.code}|${ticket.seatOrGate}|${ticket.price}|${ticket.passenger}|${ticket.note}|${ticket.tripLabel}`;

  useEffect(() => {
    let active = true;
    void renderSingleTicketPng(ticket)
      .then(({ dataUrl }) => {
        if (active) setSrc(dataUrl);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [ticketKey]);

  return (
    <button
      type="button"
      className="live-skeuo-ticket-frame"
      onClick={onClick}
      aria-label={`预览拟物票据 ${ticket.fromPlace} 到 ${ticket.toPlace}`}
    >
      {src ? (
        <img src={src} alt={`${ticket.fromPlace} → ${ticket.toPlace} ${TICKET_KIND_META[ticket.kind].label}`} loading="lazy" />
      ) : (
        <div className="live-skeuo-ticket-skeleton">正在绘制拟物票据…</div>
      )}
    </button>
  );
}

function emptyDraft(trips: Journey[], defaultTripId?: string | null): Omit<TravelTicket, 'id' | 'createdAt'> {
  const trip = defaultTripId ? trips.find((item) => item.id === defaultTripId) : null;
  return {
    kind: 'train',
    tripId: trip?.id ?? null,
    tripLabel: trip?.title ?? '',
    date: trip?.startDate ?? localDay(new Date()),
    endDate: '',
    time: '09:00',
    arriveTime: '',
    fromPlace: '',
    toPlace: '',
    code: '',
    seatOrGate: '',
    price: 0,
    passenger: '',
    note: '',
  };
}

/** 路线图空状态精致矢量插画（两座城市坐标点 + 弧线轨迹 + 小飞机） */
function TicketRouteEmptyArt() {
  return (
    <svg className="ticket-route-empty-art" viewBox="0 0 200 96" width="200" height="96" aria-hidden="true">
      <rect x="6" y="8" width="188" height="80" rx="14" fill="color-mix(in srgb, var(--style-accent, #c57d3b) 7%, transparent)" stroke="color-mix(in srgb, var(--line-strong, #d5c6b6) 75%, transparent)" strokeDasharray="4 4" />
      <path d="M44 62 Q 100 18 156 54" fill="none" stroke="var(--style-accent, #c57d3b)" strokeWidth="2.2" strokeDasharray="5 4" strokeLinecap="round" opacity="0.85" />
      {/* 起点城市图钉 */}
      <circle cx="44" cy="62" r="7" fill="var(--style-accent, #c57d3b)" opacity="0.2" />
      <circle cx="44" cy="62" r="4" fill="var(--style-accent, #c57d3b)" />
      {/* 终点城市图钉 */}
      <circle cx="156" cy="54" r="7" fill="var(--style-accent, #c57d3b)" opacity="0.2" />
      <circle cx="156" cy="54" r="4" fill="var(--style-accent, #c57d3b)" />
      {/* 弧线中点纸飞机 */}
      <g transform="translate(94 31) rotate(8)">
        <path d="M0 7 L15 2 L9 14 L7 9 Z" fill="var(--style-accent, #c57d3b)" />
      </g>
    </svg>
  );
}

/** 互动 SVG 出行路线图预览组件（基于真实离线中国省+地级市两级行政区划底图） */
export function TicketRouteSvgPreview({
  tickets,
  onAddTicket,
}: {
  tickets: TravelTicket[];
  onAddTicket?: () => void;
}) {
  const segments = useMemo(() => extractRouteSegments(tickets), [tickets]);
  const [chinaGeo, setChinaGeo] = useState<AdministrativeGeoJSON | null>(() => getCachedNationalMap());
  const [cityMaps, setCityMaps] = useState<Record<string, AdministrativeGeoJSON>>({});

  useEffect(() => {
    if (chinaGeo) return;
    let active = true;
    void loadNationalMap()
      .then((geo) => {
        if (active) setChinaGeo(geo);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [chinaGeo]);

  const W = 720;
  const H = 400;

  const viewport = useMemo(() => {
    if (segments.length === 0) return null;
    const allCoords = segments.flatMap((s) => [s.from.coord, s.to.coord]);
    const lngs = allCoords.map((c) => c[0]);
    const lats = allCoords.map((c) => c[1]);
    const rawMinLng = Math.min(...lngs);
    const rawMaxLng = Math.max(...lngs);
    const rawMinLat = Math.min(...lats);
    const rawMaxLat = Math.max(...lats);
    const midLat = (rawMinLat + rawMaxLat) / 2;
    const cosLat = Math.max(0.45, Math.cos((midLat * Math.PI) / 180));

    let spanLng = Math.max(4.6, (rawMaxLng - rawMinLng) * 1.48);
    let spanLat = Math.max(3.0, (rawMaxLat - rawMinLat) * 1.56);
    const targetRatio = W / H;
    const currentRatio = (spanLng * cosLat) / spanLat;
    if (currentRatio > targetRatio) {
      spanLat = (spanLng * cosLat) / targetRatio;
    } else {
      spanLng = (spanLat * targetRatio) / cosLat;
    }
    const centerLng = (rawMinLng + rawMaxLng) / 2;
    const centerLat = (rawMinLat + rawMaxLat) / 2;
    return {
      minLng: centerLng - spanLng / 2,
      maxLng: centerLng + spanLng / 2,
      minLat: centerLat - spanLat / 2,
      maxLat: centerLat + spanLat / 2,
      spanLng,
    };
  }, [segments]);

  // 自动加载当前视口内涉及省份的地级市矢量边界，让小站/县市周边地理轮廓清晰呈现
  const visibleProvinceCodes = useMemo(() => {
    if (!chinaGeo || !viewport) return [];
    const padLng = viewport.spanLng * 0.28;
    const padLat = (viewport.maxLat - viewport.minLat) * 0.32;
    return chinaGeo.features
      .filter((feature) => {
        const c = feature.properties.center ?? feature.properties.centroid;
        if (!c || c.length < 2) return false;
        return (
          c[0] >= viewport.minLng - padLng
          && c[0] <= viewport.maxLng + padLng
          && c[1] >= viewport.minLat - padLat
          && c[1] <= viewport.maxLat + padLat
        );
      })
      .map((f) => String(f.properties.adcode))
      .filter((code) => /^\d{6}$/.test(code) && code !== '100000')
      .slice(0, 14);
  }, [chinaGeo, viewport]);

  useEffect(() => {
    if (!visibleProvinceCodes.length) return;
    let active = true;
    const initial: Record<string, AdministrativeGeoJSON> = {};
    const toLoad: string[] = [];
    for (const code of visibleProvinceCodes) {
      const cached = getCachedProvinceMap(code);
      if (cached) initial[code] = cached;
      else toLoad.push(code);
    }
    if (Object.keys(initial).length > 0) {
      setCityMaps((prev) => ({ ...prev, ...initial }));
    }
    if (!toLoad.length) return;
    void Promise.all(
      toLoad.map((code) => loadProvinceMap(code).then((geo) => [code, geo] as const).catch(() => null)),
    ).then((loaded) => {
      if (!active) return;
      const patch: Record<string, AdministrativeGeoJSON> = {};
      for (const item of loaded) {
        if (item) patch[item[0]] = item[1];
      }
      if (Object.keys(patch).length > 0) {
        setCityMaps((prev) => ({ ...prev, ...patch }));
      }
    });
    return () => { active = false; };
  }, [visibleProvinceCodes]);

  const project = ([lng, lat]: [number, number]): [number, number] => {
    if (!viewport) return [0, 0];
    return [
      ((lng - viewport.minLng) / (viewport.maxLng - viewport.minLng)) * W,
      H - ((lat - viewport.minLat) / (viewport.maxLat - viewport.minLat)) * H,
    ];
  };

  const buildFeaturePath = (geometry: AdministrativeGeoJSON['features'][number]['geometry'], dense = false): string => {
    const buildRings = (rings: number[][][]): string =>
      rings
        .map((ring) => {
          if (ring.length < 3) return '';
          const step = dense
            ? (ring.length > 360 ? 3 : ring.length > 140 ? 2 : 1)
            : (ring.length > 260 ? 3 : ring.length > 100 ? 2 : 1);
          let d = '';
          for (let i = 0; i < ring.length; i += step) {
            const [x, y] = project([ring[i][0], ring[i][1]]);
            d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)} `;
          }
          return `${d}Z`;
        })
        .filter(Boolean)
        .join(' ');
    const { type, coordinates } = geometry;
    return type === 'Polygon'
      ? buildRings(coordinates as number[][][])
      : (coordinates as number[][][][]).map((poly) => buildRings(poly)).join(' ');
  };

  const provincePaths = useMemo(() => {
    if (!chinaGeo || !viewport) return [];
    return chinaGeo.features.map((feature) => {
      const c = feature.properties.center ?? feature.properties.centroid;
      const pos = c && c.length >= 2 ? project([c[0], c[1]]) : null;
      const shortName = String(feature.properties.name || '')
        .replace(/(?:省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '');
      return {
        id: String(feature.properties.adcode),
        d: buildFeaturePath(feature.geometry, false),
        label: shortName,
        pos,
      };
    });
  }, [chinaGeo, viewport]);

  const cityFeatures = useMemo(() => {
    if (!viewport) return [];
    const list: Array<{ id: string; d: string; label: string; pos: [number, number] | null }> = [];
    for (const code of visibleProvinceCodes) {
      const geo = cityMaps[code];
      if (!geo) continue;
      for (const feature of geo.features) {
        const c = feature.properties.center ?? feature.properties.centroid;
        const pos = c && c.length >= 2 ? project([c[0], c[1]]) : null;
        const shortName = String(feature.properties.name || '')
          .replace(/(?:市|地区|盟|自治州|林区)$/, '');
        list.push({
          id: `${code}-${feature.properties.adcode}`,
          d: buildFeaturePath(feature.geometry, true),
          label: shortName,
          pos,
        });
      }
    }
    return list;
  }, [cityMaps, visibleProvinceCodes, viewport]);

  if (segments.length === 0 || !viewport) {
    return (
      <div className="ticket-route-empty">
        <TicketRouteEmptyArt />
        <strong>还没有可连线的出发地与目的地</strong>
        <p>记下包含城市、高铁站、机场或高速收费站的票据（如“北京南站 → 天津站”），即可自动绘制出行路线图。</p>
        {onAddTicket && (
          <button type="button" className="primary ticket-icon-btn" onClick={onAddTicket}>
            <TicketSvgIcon name="plus" size={14} />
            <span>记一张车票 / 机票</span>
          </button>
        )}
      </div>
    );
  }

  const uniqueNodes: Array<{ name: string; coord: [number, number]; order: number }> = [];
  const seen = new Set<string>();
  for (const seg of segments) {
    if (!seen.has(seg.from.cityName)) {
      seen.add(seg.from.cityName);
      uniqueNodes.push({ name: seg.from.cityName, coord: seg.from.coord, order: uniqueNodes.length + 1 });
    }
    if (!seen.has(seg.to.cityName)) {
      seen.add(seg.to.cityName);
      uniqueNodes.push({ name: seg.to.cityName, coord: seg.to.coord, order: uniqueNodes.length + 1 });
    }
  }
  const nodePositions = uniqueNodes.map((n) => ({ ...n, pos: project(n.coord) }));
  const showCityLabels = viewport.spanLng <= 18;

  return (
    <div className="ticket-route-svg-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="ticket-route-svg" role="img" aria-label="出行路线图">
        <defs>
          <linearGradient id="zyRouteOcean" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e4f0f8" />
            <stop offset="100%" stopColor="#f2f7fb" />
          </linearGradient>
          <clipPath id="zyRouteMapClip">
            <rect x="0" y="0" width={W} height={H} rx="16" />
          </clipPath>
        </defs>
        <g clipPath="url(#zyRouteMapClip)">
          <rect x="0" y="0" width={W} height={H} fill="url(#zyRouteOcean)" />

          {/* 省级陆地底色 */}
          {provincePaths.map((prov) => (
            <path
              key={prov.id}
              d={prov.d}
              fill="#fffcf6"
              stroke="none"
            />
          ))}

          {/* 地级市精细行政区划边界 */}
          {cityFeatures.map((city) => (
            <path
              key={city.id}
              d={city.d}
              fill="none"
              stroke="#e5d9cb"
              strokeWidth="0.72"
              strokeLinejoin="round"
            />
          ))}

          {/* 省级主边界（叠加在市级边界上方，层次更清晰） */}
          {provincePaths.map((prov) => (
            <path
              key={`border-${prov.id}`}
              d={prov.d}
              fill="none"
              stroke="#cbb7a1"
              strokeWidth="1.25"
              strokeLinejoin="round"
            />
          ))}

          {/* 细微地名水印：放大区域显示周边地级市名，跨大区显示省名 */}
          {showCityLabels
            ? cityFeatures.map((city) => {
                if (!city.pos || !city.label) return null;
                const [cx, cy] = city.pos;
                if (cx < 28 || cx > W - 28 || cy < 20 || cy > H - 16) return null;
                const tooCloseToPin = nodePositions.some((n) => Math.hypot(n.pos[0] - cx, n.pos[1] - cy) < 42);
                if (tooCloseToPin) return null;
                return (
                  <text
                    key={`lbl-${city.id}`}
                    x={cx}
                    y={cy}
                    textAnchor="middle"
                    fill="#9e8e7e"
                    fontSize="9.2"
                    fontWeight="500"
                    opacity="0.72"
                  >
                    {city.label}
                  </text>
                );
              })
            : provincePaths.map((prov) => {
                if (!prov.pos || !prov.label) return null;
                const [px, py] = prov.pos;
                if (px < 28 || px > W - 28 || py < 20 || py > H - 16) return null;
                const tooCloseToPin = nodePositions.some((n) => Math.hypot(n.pos[0] - px, n.pos[1] - py) < 44);
                if (tooCloseToPin) return null;
                return (
                  <text
                    key={`plbl-${prov.id}`}
                    x={px}
                    y={py}
                    textAnchor="middle"
                    fill="#a89886"
                    fontSize="10.5"
                    fontWeight="600"
                    opacity="0.65"
                  >
                    {prov.label}
                  </text>
                );
              })}

          {segments.map((seg, idx) => {
            const [x1, y1] = project(seg.from.coord);
            const [x2, y2] = project(seg.to.coord);
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;
            const dx = x2 - x1;
            const dy = y2 - y1;
            const dist = Math.hypot(dx, dy) || 1;
            const curve = seg.ticket.kind === 'flight' ? 0.24 : 0.14;
            const sign = idx % 2 === 0 ? -1 : 1;
            const cx = midX + (-dy / dist) * dist * curve * sign;
            const cy = midY + (dx / dist) * dist * curve * sign;
            const bx = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
            const by = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
            const color = TICKET_KIND_META[seg.ticket.kind].routeColor;
            const rawLabel = seg.ticket.code || `${seg.distanceKm}km`;
            const shortLabel = rawLabel.length > 9 ? `${rawLabel.slice(0, 8)}…` : rawLabel;
            const pillW = Math.max(66, Math.min(104, shortLabel.length * 8.5 + 22));
            return (
              <g key={seg.ticket.id}>
                <path
                  d={`M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`}
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth={seg.ticket.kind === 'flight' ? 5 : 5.6}
                  strokeLinecap="round"
                  opacity="0.82"
                />
                <path
                  d={`M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={seg.ticket.kind === 'flight' ? 2.6 : 3.2}
                  strokeDasharray={seg.ticket.kind === 'flight' ? '7 5' : undefined}
                  strokeLinecap="round"
                />
                {dist >= 46 && (
                  <>
                    <rect
                      x={bx - pillW / 2}
                      y={by - 11.5}
                      width={pillW}
                      height="23"
                      rx="11.5"
                      fill="rgba(255, 252, 247, 0.96)"
                      stroke={color}
                      strokeWidth="1.35"
                    />
                    <text x={bx} y={by + 4} textAnchor="middle" fill="#2a221d" fontSize="11" fontWeight="700">
                      {shortLabel}
                    </text>
                  </>
                )}
              </g>
            );
          })}

          {nodePositions.map((node) => {
            const [nx, ny] = node.pos;
            return (
              <g key={node.name}>
                <circle cx={nx} cy={ny} r="10.5" fill="#dc563c" stroke="#fffcf6" strokeWidth="2.6" />
                <text x={nx} y={ny + 3.5} textAnchor="middle" fill="#ffffff" fontSize="10.5" fontWeight="800">
                  {node.order}
                </text>
                <text
                  x={nx}
                  y={ny - 15}
                  textAnchor="middle"
                  fill="#26201c"
                  stroke="#fffcf6"
                  strokeWidth="4"
                  paintOrder="stroke"
                  fontSize="13.5"
                  fontWeight="800"
                >
                  {node.name}
                </text>
              </g>
            );
          })}
        </g>
        <rect x="0.75" y="0.75" width={W - 1.5} height={H - 1.5} rx="15.5" fill="none" stroke="rgba(186, 165, 146, 0.55)" strokeWidth="1.5" />
      </svg>
    </div>
  );
}

/** 供成就系统直接嵌入的「出行票夹珍藏墙」：直接展示实时高清拟物票据与出行路线图 */
export function AchievementsTicketShowcase({
  trips,
  onNotice,
  onError,
}: {
  trips: Journey[];
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const [tickets, setTickets] = useState<TravelTicket[]>(() => loadTicketsFromStorage());
  const [viewMode, setViewMode] = useState<'tickets' | 'route'>('tickets');
  const [exporting, setExporting] = useState(false);
  const [preview, setPreview] = useState<ExportPreview | null>(null);

  useEffect(() => {
    const sync = () => setTickets(loadTicketsFromStorage());
    window.addEventListener('storage', sync);
    window.addEventListener('zhouyou-tickets-updated', sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('zhouyou-tickets-updated', sync);
    };
  }, []);

  const routeSegments = useMemo(() => extractRouteSegments(tickets), [tickets]);
  const totalCost = useMemo(() => tickets.reduce((sum, item) => sum + (Number(item.price) || 0), 0), [tickets]);
  const totalKm = useMemo(() => routeSegments.reduce((sum, seg) => sum + seg.distanceKm, 0), [routeSegments]);

  async function openSinglePreview(ticket: TravelTicket) {
    setExporting(true);
    try {
      const { blob, dataUrl } = await renderSingleTicketPng(ticket);
      setPreview({
        title: `${ticket.fromPlace} → ${ticket.toPlace}`,
        fileName: `周游票夹-${(ticket.fromPlace || 'ticket').replace(/[\\/:*?"<>|]/g, '_')}.png`,
        dataUrl,
        blob,
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : '拟物票据生成失败');
    } finally {
      setExporting(false);
    }
  }

  async function exportCollage() {
    if (!tickets.length) return;
    setExporting(true);
    try {
      const title = trips[0]?.title || '我的出行票夹珍藏';
      const { blob, dataUrl } = await renderTripTicketCollagePng(title, tickets);
      setPreview({ title: '出行票夹合集长图', fileName: '周游出行票夹合集.png', dataUrl, blob });
    } catch (error) {
      onError(error instanceof Error ? error.message : '票夹长图生成失败');
    } finally {
      setExporting(false);
    }
  }

  async function exportRoutePoster() {
    if (!routeSegments.length) return;
    setExporting(true);
    try {
      const { blob, dataUrl } = await renderTripRouteMapPng('我的票夹出行路线图', tickets);
      setPreview({ title: '出行路线图海报', fileName: '周游票夹出行路线图.png', dataUrl, blob });
    } catch (error) {
      onError(error instanceof Error ? error.message : '路线图海报生成失败');
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="card achievements-ticket-showcase">
      <div className="ticket-showcase-head">
        <div>
          <span className="eyebrow">TICKET KEEPSAKES</span>
          <h2>{t('出行票夹珍藏墙', 'Ticket Keepsake Wall')}</h2>
          <p className="muted">
            {tickets.length > 0
              ? t(
                `已珍藏 ${tickets.length} 张拟物票据 · 累计 ¥${totalCost.toFixed(1)}${totalKm > 0 ? ` · 约 ${totalKm} km` : ''}`,
                `${tickets.length} skeuomorphic tickets · ¥${totalCost.toFixed(1)}${totalKm > 0 ? ` · ~${totalKm} km` : ''}`,
              )
              : t('在「旅行手账」里的出行票夹记下车票、机票或高速过路费，这里会直接陈列你的拟物票根与路线图。', 'Log train tickets, flights, or tolls in Travel Journal to display skeuomorphic stubs and route maps here.')}
          </p>
        </div>
        {tickets.length > 0 && (
          <div className="ticket-showcase-controls">
            <div className="ticket-view-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={viewMode === 'tickets'} className={viewMode === 'tickets' ? 'is-active' : ''} onClick={() => setViewMode('tickets')}>
                <TicketSvgIcon name="ticket" size={14} /> {t('拟物票根', 'Stubs')}
              </button>
              <button type="button" role="tab" aria-selected={viewMode === 'route'} className={viewMode === 'route' ? 'is-active' : ''} onClick={() => setViewMode('route')}>
                <TicketSvgIcon name="route" size={14} /> {t('路线图', 'Route')}
              </button>
            </div>
            <button type="button" className="secondary ticket-icon-btn" disabled={exporting} onClick={() => void (viewMode === 'tickets' ? exportCollage() : exportRoutePoster())}>
              <TicketSvgIcon name="download" size={14} />
              <span>{viewMode === 'tickets' ? t('保存长图', 'Save Collage') : t('保存海报', 'Save Poster')}</span>
            </button>
          </div>
        )}
      </div>

      {tickets.length === 0 ? (
        <div className="ticket-showcase-empty">
          <TicketWalletHeroArt />
          <div>
            <strong>{t('票夹珍藏墙正等待第一张票根', 'Your Ticket Wall Awaits')}</strong>
            <p className="muted">{t('前往「旅行手账」中的出行票夹添加高铁票、登机牌或高速过路费，即可在此直接预览高清拟物票据。', 'Open Ticket Wallet inside Travel Journal to log tickets and preview skeuomorphic keepsakes right here.')}</p>
          </div>
        </div>
      ) : viewMode === 'tickets' ? (
        <div className="live-skeuo-grid">
          {tickets.map((ticket) => (
            <div key={ticket.id} className="live-skeuo-item">
              <LiveSkeuoTicketImage ticket={ticket} onClick={() => void openSinglePreview(ticket)} />
            </div>
          ))}
        </div>
      ) : (
        <TicketRouteSvgPreview tickets={tickets} />
      )}

      {preview && (
        <div className="dialog-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreview(null); }}>
          <div className="dialog ticket-preview-dialog" role="dialog" aria-modal="true" aria-label={preview.title}>
            <div className="card-heading">
              <h3>{preview.title}</h3>
              <button type="button" className="text-button" onClick={() => setPreview(null)}>关闭</button>
            </div>
            <div className="ticket-preview-stage">
              <img src={preview.dataUrl} alt={preview.title} />
            </div>
            <p className="muted" style={{ fontSize: 12.5, textAlign: 'center', margin: '6px 0 0' }}>
              手机端可长按上方图片保存，或点击下方按钮下载 PNG 原图
            </p>
            <div className="dialog-actions" style={{ justifyContent: 'center', marginTop: 10 }}>
              <button
                type="button"
                className="primary ticket-icon-btn"
                onClick={() => {
                  downloadBlob(preview.blob, preview.fileName);
                  onNotice(`已导出 ${preview.fileName}`);
                }}
              >
                <TicketSvgIcon name="download" size={15} />
                <span>下载高清 PNG</span>
              </button>
              <button type="button" className="secondary" onClick={() => setPreview(null)}>完成</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

const KIND_ICON_MAP: Record<TicketKind, 'train' | 'flight' | 'hotel' | 'toll' | 'bus' | 'ferry' | 'stub'> = {
  train: 'train',
  flight: 'flight',
  hotel: 'hotel',
  toll: 'toll',
  bus: 'bus',
  ferry: 'ferry',
  ticket: 'stub',
};

export default function TicketWalletView({ trips, initialTripId = null, lockedTripId = null, compactMode = false, onNotice, onError }: TicketWalletViewProps) {
  const { t } = useI18n();
  const effectiveTripId = lockedTripId ?? initialTripId;
  const [tickets, setTickets] = useState<TravelTicket[]>(() => loadTicketsFromStorage());
  const [selectedGroup, setSelectedGroup] = useState<string>(() => (effectiveTripId ? `trip:${effectiveTripId}` : 'all'));
  const [subView, setSubView] = useState<'wallet' | 'route'>('wallet');
  const [inlineRouteOpen, setInlineRouteOpen] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Omit<TravelTicket, 'id' | 'createdAt'>>(() => emptyDraft(trips, effectiveTripId));
  const [priceText, setPriceText] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [parsingShot, setParsingShot] = useState(false);
  const [lookupStatus, setLookupStatus] = useState('');
  const [lookupError, setLookupError] = useState('');
  const [lookupStops, setLookupStops] = useState<string[]>([]);
  const [scanPreviewUrl, setScanPreviewUrl] = useState('');
  const [scanBadges, setScanBadges] = useState<string[]>([]);
  const [scanError, setScanError] = useState('');
  const [scanStatus, setScanStatus] = useState('');
  const [batchItems, setBatchItems] = useState<BatchScanItem[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const batchCancelRef = useRef(false);
  const shotInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const batchQuickInputRef = useRef<HTMLInputElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const [preview, setPreview] = useState<ExportPreview | null>(null);

  useEffect(() => {
    if (effectiveTripId) {
      setSelectedGroup(`trip:${effectiveTripId}`);
    } else {
      setSelectedGroup('all');
    }
  }, [effectiveTripId]);

  useEffect(() => {
    const sync = () => setTickets(loadTicketsFromStorage());
    window.addEventListener('zhouyou-tickets-updated', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('zhouyou-tickets-updated', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const persistTickets = (next: TravelTicket[]) => {
    const sorted = [...next].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    setTickets(sorted);
    saveTicketsToStorage(sorted);
    window.dispatchEvent(new Event('zhouyou-tickets-updated'));
  };

  const groupOptions = useMemo(() => {
    const map = new Map<string, string>();
    map.set('all', t('全部票据', 'All Tickets'));
    for (const trip of trips) {
      map.set(`trip:${trip.id}`, `${trip.title} (${trip.startDate})`);
    }
    for (const item of tickets) {
      if (item.tripId && !map.has(`trip:${item.tripId}`)) {
        map.set(`trip:${item.tripId}`, item.tripLabel || '已关联旅行');
      } else if (!item.tripId && item.tripLabel.trim()) {
        map.set(`label:${item.tripLabel.trim()}`, item.tripLabel.trim());
      }
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [trips, tickets, t]);

  const visibleTickets = useMemo(() => {
    if (selectedGroup === 'all') return tickets;
    if (selectedGroup.startsWith('trip:')) {
      const tid = selectedGroup.slice(5);
      return tickets.filter((item) => item.tripId === tid);
    }
    if (selectedGroup.startsWith('label:')) {
      const lbl = selectedGroup.slice(6);
      return tickets.filter((item) => !item.tripId && item.tripLabel.trim() === lbl);
    }
    return tickets;
  }, [tickets, selectedGroup]);

  const routeSegments = useMemo(() => extractRouteSegments(visibleTickets), [visibleTickets]);
  const totalCost = useMemo(() => visibleTickets.reduce((sum, item) => sum + (Number(item.price) || 0), 0), [visibleTickets]);
  const totalKm = useMemo(() => routeSegments.reduce((sum, seg) => sum + seg.distanceKm, 0), [routeSegments]);
  const activeGroupTitle = useMemo(() => {
    const found = groupOptions.find((opt) => opt.value === selectedGroup);
    return selectedGroup === 'all' ? '我的出行票夹' : (found?.label || '出行票夹');
  }, [groupOptions, selectedGroup]);

  function openNewEditor(defaultKind: TicketKind = 'train', preserveBatch = false) {
    const linkedTripId = selectedGroup.startsWith('trip:') ? selectedGroup.slice(5) : null;
    const base = emptyDraft(trips, linkedTripId);
    if (selectedGroup.startsWith('label:')) {
      base.tripLabel = selectedGroup.slice(6);
    }
    base.kind = defaultKind;
    setEditingId(null);
    setDraft(base);
    setPriceText('');
    setLookupStatus('');
    setLookupError('');
    setLookupStops([]);
    setScanPreviewUrl('');
    setScanBadges([]);
    setScanError('');
    setScanStatus('');
    if (!preserveBatch) {
      batchCancelRef.current = true;
      setBatchItems([]);
      setBatchRunning(false);
    }
    setEditorOpen(true);
    return base;
  }

  function openEditEditor(ticket: TravelTicket) {
    batchCancelRef.current = true;
    setBatchItems([]);
    setBatchRunning(false);
    setEditingId(ticket.id);
    setDraft({
      kind: ticket.kind,
      tripId: ticket.tripId,
      tripLabel: ticket.tripLabel,
      date: ticket.date,
      endDate: ticket.endDate ?? '',
      time: ticket.time,
      arriveTime: ticket.arriveTime,
      fromPlace: ticket.fromPlace,
      toPlace: ticket.toPlace,
      code: ticket.code,
      seatOrGate: ticket.seatOrGate,
      price: ticket.price,
      passenger: ticket.passenger,
      note: ticket.note,
    });
    setPriceText(ticket.price ? String(ticket.price) : '');
    setLookupStatus('');
    setLookupError('');
    setLookupStops([]);
    setScanPreviewUrl('');
    setScanBadges([]);
    setScanError('');
    setScanStatus('');
    setEditorOpen(true);
  }

  async function lookupByCode(overrideFrom?: string, overrideTo?: string) {
    if (lookingUp) return;
    const code = draft.code.trim().toUpperCase();
    if (!code) {
      setLookupError(draft.kind === 'flight' ? '请先输入航班号，如 MU5801' : '请先输入车次号，如 C2015 / G128');
      return;
    }
    const queryFrom = (overrideFrom ?? draft.fromPlace).trim();
    const queryTo = (overrideTo ?? draft.toPlace).trim();
    setLookingUp(true);
    setLookupError('');
    if (!overrideFrom && !overrideTo) setLookupStops([]);
    setLookupStatus(draft.kind === 'flight' ? `正在联网查询 ${code} 航班起降机场与时刻…` : `正在联网查询 ${code} 时刻表与参考票价…`);
    try {
      const linkedTrip = draft.tripId ? trips.find((item) => item.id === draft.tripId) : null;
      const result = await plannerApi<{
        code: string;
        fromLocation: string;
        toLocation: string;
        city: string;
        startTime: string;
        endTime: string;
        amountYuan: number | null;
        priceNote: string;
        stops: string[];
        note: string;
      }>(
        'booking-lookup',
        {
          kind: draft.kind === 'flight' ? 'flight' : 'train',
          code,
          date: draft.date,
          fromLocation: queryFrom,
          toLocation: queryTo,
          planContext: linkedTrip ? {
            startDate: linkedTrip.startDate,
            endDate: linkedTrip.endDate,
            cities: linkedTrip.cities.map((c) => c.name),
          } : undefined,
        },
        AbortSignal.timeout(90000),
        (stage) => setLookupStatus(stage),
      );
      setDraft((prev) => ({
        ...prev,
        code: result.code || code,
        ...(overrideFrom ? { fromPlace: overrideFrom } : result.fromLocation ? { fromPlace: result.fromLocation } : {}),
        ...(overrideTo ? { toPlace: overrideTo } : result.toLocation ? { toPlace: result.toLocation } : {}),
        ...(result.startTime ? { time: result.startTime } : {}),
        ...(result.endTime ? { arriveTime: result.endTime } : {}),
        ...(result.note && !prev.note ? { note: result.note } : {}),
      }));
      if (result.amountYuan != null && !priceText.trim()) {
        setPriceText(String(result.amountYuan));
      }
      if (result.stops?.length) {
        setLookupStops(result.stops);
      }
      const route = [overrideFrom || result.fromLocation, overrideTo || result.toLocation].filter(Boolean).join(' → ');
      const timeRange = [result.startTime, result.endTime].filter(Boolean).join('—');
      const priceHint = result.amountYuan != null ? `，参考票价 ${currency(result.amountYuan)}` : '';
      setLookupStatus(`已查到 ${result.code || code}${route ? `：${route}` : ''}${timeRange ? `（${timeRange}）` : ''}${priceHint}。${result.priceNote || ''}`);
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : '联网查询失败，请手动填写');
      setLookupStatus('');
    } finally {
      setLookingUp(false);
    }
  }

  async function recognizeSingleFile(
    file: File,
    baseDraft: Omit<TravelTicket, 'id' | 'createdAt'>,
    onStage?: (stage: string) => void,
    onPreview?: (dataUrl: string) => void,
  ): Promise<{ previewUrl: string; providerLabel?: string; entries: Array<{ draft: Omit<TravelTicket, 'id' | 'createdAt'>; badges: string[] }> }> {
    const imageDataUrl = await compressTicketImage(file);
    onPreview?.(imageDataUrl);
    const linkedTrip = baseDraft.tripId ? trips.find((item) => item.id === baseDraft.tripId) : null;
    const result = await plannerApi<{ bookings: BookingRecord[]; providerLabel?: string }>(
      'booking-parse',
      {
        imageDataUrl,
        planContext: linkedTrip ? {
          startDate: linkedTrip.startDate,
          endDate: linkedTrip.endDate,
          cities: linkedTrip.cities.map((c) => c.name),
        } : undefined,
      },
      AbortSignal.timeout(95000),
      (stage) => onStage?.(stage),
    );
    const matched = (result.bookings ?? []).filter(
      (b) => b.kind === 'train' || b.kind === 'flight' || b.kind === 'hotel' || b.kind === 'ticket',
    );
    if (matched.length === 0) {
      throw new Error('未在图片中识别到车票、航班、酒店或门票信息');
    }
    return {
      previewUrl: imageDataUrl,
      providerLabel: result.providerLabel,
      entries: matched.map((b) => bookingToTicketDraft(b, baseDraft)),
    };
  }

  async function runBatchScanQueue(
    queue: Array<{ id: string; file: File; fileName: string }>,
    baseDraft: Omit<TravelTicket, 'id' | 'createdAt'>,
  ) {
    if (queue.length === 0) return;
    batchCancelRef.current = false;
    setBatchRunning(true);
    setScanError('');
    setScanStatus('');

    try {
      for (const task of queue) {
        if (batchCancelRef.current) {
          setBatchItems((prev) =>
            prev.map((item) =>
              item.id === task.id && item.status === 'pending'
                ? { ...item, status: 'error', error: '已停止识别' }
                : item,
            ),
          );
          continue;
        }

        setBatchItems((prev) =>
          prev.map((item) =>
            item.id === task.id
              ? { ...item, status: 'scanning', stageText: '正在压缩并读取票面…', error: undefined }
              : item,
          ),
        );

        try {
          const parsed = await recognizeSingleFile(
            task.file,
            baseDraft,
            (stage) => {
              setBatchItems((prev) =>
                prev.map((item) => (item.id === task.id ? { ...item, stageText: stage } : item)),
              );
            },
            (previewUrl) => {
              setBatchItems((prev) =>
                prev.map((item) => (item.id === task.id ? { ...item, previewUrl } : item)),
              );
            },
          );

          setBatchItems((prev) => {
            const idx = prev.findIndex((item) => item.id === task.id);
            if (idx === -1) return prev;
            const nextItems: BatchScanItem[] = parsed.entries.map((entry, entryIdx) => ({
              id: entryIdx === 0 ? task.id : createLocalId(),
              fileName: parsed.entries.length > 1 ? `${task.fileName} (${entryIdx + 1}/${parsed.entries.length})` : task.fileName,
              previewUrl: parsed.previewUrl,
              file: entryIdx === 0 ? task.file : undefined,
              status: 'ready',
              selected: true,
              draft: entry.draft,
              badges: entry.badges,
              providerLabel: parsed.providerLabel,
            }));
            return [...prev.slice(0, idx), ...nextItems, ...prev.slice(idx + 1)];
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : '识票失败，请重试或手动填写';
          setBatchItems((prev) =>
            prev.map((item) =>
              item.id === task.id
                ? { ...item, status: 'error', error: msg, stageText: undefined, selected: false }
                : item,
            ),
          );
        }
      }
    } finally {
      setBatchRunning(false);
    }
  }

  async function parseTicketFiles(fileList: FileList | File[] | null, baseOverride?: Omit<TravelTicket, 'id' | 'createdAt'>) {
    if (!fileList || parsingShot || batchRunning) return;
    const rawFiles = Array.from(fileList);
    if (rawFiles.length === 0) return;
    const imageFiles = rawFiles.filter((file) => file.type.startsWith('image/'));
    if (imageFiles.length === 0) {
      setScanError('请选择图片格式的票据截图或纸质车票照片');
      return;
    }

    const baseDraft = baseOverride ?? {
      ...draft,
      fromPlace: '',
      toPlace: '',
      code: '',
      seatOrGate: '',
      arriveTime: '',
      endDate: '',
      price: 0,
      note: '',
    };

    // 编辑已有票据，或当前非批量模式下仅选了 1 张图：优先单票体验（若单图识别出多张票会自动转入批量列表）
    const shouldTrySingle = Boolean(editingId) || (batchItems.length === 0 && imageFiles.length === 1);
    if (shouldTrySingle) {
      const file = imageFiles[0];
      setParsingShot(true);
      setScanError('');
      setScanBadges([]);
      setLookupError('');
      setScanStatus('正在识别票据（支持电子截图与蓝/红纸质火车票）…');
      try {
        const parsed = await recognizeSingleFile(
          file,
          editingId ? draft : baseDraft,
          (stage) => setScanStatus(stage),
          (previewUrl) => setScanPreviewUrl(previewUrl),
        );
        if (!editingId && parsed.entries.length > 1) {
          const multiItems: BatchScanItem[] = parsed.entries.map((entry, idx) => ({
            id: createLocalId(),
            fileName: `${file.name || '票据截图'} (${idx + 1}/${parsed.entries.length})`,
            previewUrl: parsed.previewUrl,
            file: idx === 0 ? file : undefined,
            status: 'ready',
            selected: true,
            draft: entry.draft,
            badges: entry.badges,
            providerLabel: parsed.providerLabel,
          }));
          setBatchItems(multiItems);
          setScanStatus(`单张图片识别到 ${multiItems.length} 张票据${parsed.providerLabel ? `（${parsed.providerLabel}）` : ''}，可核对后一键全部收入票夹`);
          setScanBadges([]);
        } else {
          const first = parsed.entries[0];
          setDraft((prev) => ({
            ...prev,
            ...first.draft,
            tripId: prev.tripId,
            tripLabel: prev.tripLabel,
            passenger: prev.passenger,
          }));
          if (first.draft.price > 0) {
            setPriceText(String(first.draft.price));
          }
          setScanBadges(first.badges);
          setScanStatus(`已自动识别并填入${parsed.providerLabel ? `（${parsed.providerLabel}）` : ''}，核对后点「收入票夹」即可`);
        }
      } catch (error) {
        setScanError(error instanceof Error ? error.message : '识票失败，请裁切票面或手动填写');
        setScanStatus('');
      } finally {
        setParsingShot(false);
      }
      return;
    }

    // 多图批量模式（或向已有批量列表追加图片）
    const remainingSlots = Math.max(0, MAX_BATCH_UPLOAD_COUNT - batchItems.length);
    if (remainingSlots <= 0) {
      onError(t(`单次最多批量处理 ${MAX_BATCH_UPLOAD_COUNT} 张票据，请先导入当前列表`, `Up to ${MAX_BATCH_UPLOAD_COUNT} tickets per batch`));
      return;
    }
    const accepted = imageFiles.slice(0, remainingSlots);
    if (imageFiles.length > remainingSlots) {
      onNotice(t(`单次最多处理 ${MAX_BATCH_UPLOAD_COUNT} 张，已先载入前 ${accepted.length} 张`, `Loaded first ${accepted.length} images (max ${MAX_BATCH_UPLOAD_COUNT})`));
    }

    const newTasks = accepted.map((file, i) => ({
      id: createLocalId(),
      file,
      fileName: file.name || `票据 ${batchItems.length + i + 1}`,
    }));

    setBatchItems((prev) => [
      ...prev,
      ...newTasks.map<BatchScanItem>((task) => ({
        id: task.id,
        fileName: task.fileName,
        previewUrl: '',
        file: task.file,
        status: 'pending',
        stageText: '排队等待识别…',
        selected: false,
      })),
    ]);

    void runBatchScanQueue(newTasks, baseDraft);
  }

  function handleRetryBatchItem(itemId: string) {
    if (batchRunning || parsingShot) return;
    const target = batchItems.find((item) => item.id === itemId);
    if (!target?.file) return;
    const baseDraft: Omit<TravelTicket, 'id' | 'createdAt'> = {
      ...draft,
      fromPlace: '',
      toPlace: '',
      code: '',
      seatOrGate: '',
      arriveTime: '',
      endDate: '',
      price: 0,
      note: '',
    };
    void runBatchScanQueue([{ id: target.id, file: target.file, fileName: target.fileName }], baseDraft);
  }

  function handleLoadBatchItemToForm(item: BatchScanItem) {
    if (!item.draft) return;
    setDraft((prev) => ({
      ...item.draft!,
      tripId: prev.tripId,
      tripLabel: prev.tripLabel,
      passenger: prev.passenger || item.draft!.passenger,
    }));
    setPriceText(item.draft.price > 0 ? String(item.draft.price) : '');
    setScanPreviewUrl(item.previewUrl);
    setScanBadges(item.badges ?? []);
    setScanError('');
    setScanStatus('已将此票据载入下方表单，修改后点「收入票夹」保存');
    setBatchItems((prev) => prev.filter((x) => x.id !== item.id));
  }

  function handleSaveBatchTickets() {
    const selectedReady = batchItems.filter((item) => item.status === 'ready' && item.selected && item.draft);
    if (selectedReady.length === 0) {
      onError(t('请至少勾选 1 张已识别成功的票据', 'Select at least one recognized ticket'));
      return;
    }
    const linkedTrip = draft.tripId ? trips.find((item) => item.id === draft.tripId) : null;
    const nowIso = new Date().toISOString();
    const newRecords: TravelTicket[] = selectedReady.map((item) => {
      const d = item.draft!;
      return {
        id: createLocalId(),
        ...d,
        tripId: draft.tripId,
        tripLabel: linkedTrip ? linkedTrip.title : draft.tripLabel.trim(),
        fromPlace: d.fromPlace.trim(),
        toPlace: d.toPlace.trim(),
        code: d.code.trim(),
        seatOrGate: d.seatOrGate.trim(),
        passenger: (draft.passenger || d.passenger).trim(),
        note: d.note.trim(),
        price: Number.isFinite(d.price) && d.price >= 0 ? d.price : 0,
        createdAt: nowIso,
      };
    });

    const next = [...tickets, ...newRecords];
    persistTickets(next);
    const importedIds = new Set(selectedReady.map((item) => item.id));
    const remaining = batchItems.filter((item) => !importedIds.has(item.id));
    setBatchItems(remaining);
    if (remaining.length === 0) {
      setEditorOpen(false);
    }

    const groupAfter = selectedGroup.startsWith('trip:')
      ? next.filter((item) => item.tripId === selectedGroup.slice(5))
      : selectedGroup.startsWith('label:')
        ? next.filter((item) => !item.tripId && item.tripLabel.trim() === selectedGroup.slice(6))
        : next;
    const nextSegments = extractRouteSegments(groupAfter);
    if (nextSegments.length > 0) {
      setInlineRouteOpen(true);
      const nextKm = nextSegments.reduce((sum, seg) => sum + seg.distanceKm, 0);
      onNotice(t(
        `已批量收入 ${newRecords.length} 张票据，路线图已同步（约 ${nextKm} km）`,
        `Imported ${newRecords.length} tickets & synced route (~${nextKm} km)`,
      ));
    } else {
      onNotice(t(
        `已批量收入 ${newRecords.length} 张票据，并同步至成就珍藏墙`,
        `Imported ${newRecords.length} tickets to Wallet & Achievements`,
      ));
    }
  }

  function handleQuickBatchFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const filesCopy = Array.from(fileList);
    const base = openNewEditor('train', false);
    void parseTicketFiles(filesCopy, base);
  }

  function handleSaveTicket() {
    if (!draft.fromPlace.trim() && !draft.toPlace.trim()) {
      onError(t('请至少填写出发地或目的地/景点名称', 'Please enter departure or destination'));
      return;
    }
    const parsedPrice = Number.parseFloat(priceText);
    const linkedTrip = draft.tripId ? trips.find((item) => item.id === draft.tripId) : null;
    const record: TravelTicket = {
      id: editingId ?? createLocalId(),
      ...draft,
      tripLabel: linkedTrip ? linkedTrip.title : draft.tripLabel.trim(),
      fromPlace: draft.fromPlace.trim(),
      toPlace: draft.toPlace.trim(),
      code: draft.code.trim(),
      seatOrGate: draft.seatOrGate.trim(),
      passenger: draft.passenger.trim(),
      note: draft.note.trim(),
      price: Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : 0,
      createdAt: editingId
        ? (tickets.find((item) => item.id === editingId)?.createdAt ?? new Date().toISOString())
        : new Date().toISOString(),
    };
    const next = editingId
      ? tickets.map((item) => (item.id === editingId ? record : item))
      : [...tickets, record];
    persistTickets(next);
    setEditorOpen(false);
    const groupAfter = selectedGroup.startsWith('trip:')
      ? next.filter((item) => item.tripId === selectedGroup.slice(5))
      : selectedGroup.startsWith('label:')
        ? next.filter((item) => !item.tripId && item.tripLabel.trim() === selectedGroup.slice(6))
        : next;
    const nextSegments = extractRouteSegments(groupAfter);
    if (nextSegments.length > 0) {
      setInlineRouteOpen(true);
      const nextKm = nextSegments.reduce((sum, seg) => sum + seg.distanceKm, 0);
      onNotice(editingId
        ? t(`票据已更新，路线图已同步（约 ${nextKm} km）`, `Ticket updated & route synced (~${nextKm} km)`)
        : t(`已收入票夹，已自动生成出行路线图（约 ${nextKm} km）`, `Saved & route map auto-updated (~${nextKm} km)`));
    } else {
      onNotice(editingId ? t('票据已更新', 'Ticket updated') : t('已收入出行票夹，并同步至成就珍藏墙', 'Saved to Ticket Wallet & Achievements'));
    }
  }

  function handleDeleteTicket(id: string) {
    if (!window.confirm(t('确定删除这张票据吗？', 'Delete this ticket?'))) return;
    persistTickets(tickets.filter((item) => item.id !== id));
    onNotice(t('已删除票据', 'Ticket deleted'));
  }

  async function handleExportSingle(ticket: TravelTicket) {
    setExporting(true);
    try {
      const { blob, dataUrl } = await renderSingleTicketPng(ticket);
      const safeName = `${ticket.fromPlace || 'ticket'}-${ticket.toPlace || ticket.code || 'card'}`.replace(/[\\/:*?"<>|]/g, '_');
      setPreview({
        title: `${ticket.fromPlace} → ${ticket.toPlace}`,
        fileName: `周游票夹-${safeName}.png`,
        dataUrl,
        blob,
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : '拟物图片生成失败');
    } finally {
      setExporting(false);
    }
  }

  async function handleExportCollage() {
    if (visibleTickets.length === 0) {
      onError(t('当前分组还没有票据，先添加一张吧', 'No tickets to export yet'));
      return;
    }
    setExporting(true);
    try {
      const { blob, dataUrl } = await renderTripTicketCollagePng(activeGroupTitle, visibleTickets);
      setPreview({
        title: `${activeGroupTitle} · 票夹合集`,
        fileName: `周游票夹合集-${activeGroupTitle.replace(/[\\/:*?"<>|\s]/g, '_')}.png`,
        dataUrl,
        blob,
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : '票夹长图生成失败');
    } finally {
      setExporting(false);
    }
  }

  async function handleExportRouteMap() {
    if (routeSegments.length === 0) {
      onError(t('请先添加至少 1 张包含起终点城市/站名的票据', 'Add at least one ticket with recognizable cities/stations'));
      return;
    }
    setExporting(true);
    try {
      const { blob, dataUrl } = await renderTripRouteMapPng(activeGroupTitle, visibleTickets);
      setPreview({
        title: `${activeGroupTitle} · 出行路线图`,
        fileName: `周游出行路线图-${activeGroupTitle.replace(/[\\/:*?"<>|\s]/g, '_')}.png`,
        dataUrl,
        blob,
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : '路线图海报生成失败');
    } finally {
      setExporting(false);
    }
  }

  const kindMeta = TICKET_KIND_META[draft.kind];
  const readyBatchItems = batchItems.filter((item) => item.status === 'ready');
  const selectedBatchCount = readyBatchItems.filter((item) => item.selected).length;
  const failedBatchCount = batchItems.filter((item) => item.status === 'error').length;
  const doneBatchCount = batchItems.filter((item) => item.status === 'ready' || item.status === 'error').length;

  function closeEditor() {
    batchCancelRef.current = true;
    setBatchRunning(false);
    setBatchItems([]);
    setEditorOpen(false);
  }

  return (
    <section className={`ticket-wallet-page${compactMode ? ' is-embedded' : ''}`}>
      <input
        ref={batchQuickInputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = e.target.files;
          handleQuickBatchFiles(files);
          e.target.value = '';
        }}
      />
      <div className={compactMode ? 'ticket-wallet-embedded-head' : 'card ticket-wallet-hero is-refined'}>
        {!compactMode && (
          <div className="ticket-wallet-banner">
            <div className="ticket-wallet-banner-copy">
              <span className="eyebrow">TICKET WALLET</span>
              <h2>{t('出行票夹', 'Ticket Wallet')}</h2>
              <p className="muted">
                {t(
                  '收纳车票、登机牌与高速过路费，实时生成高清拟物票根与出行路线图，并同步陈列在成就系统。',
                  'Collect train tickets, boarding passes, and highway tolls with live skeuomorphic stubs & route maps.',
                )}
              </p>
            </div>
            <TicketWalletHeroArt />
          </div>
        )}

        <div className="ticket-wallet-metrics-bar">
          <div className="ticket-metric-item">
            <span className="ticket-metric-label">{t('票据', 'Tickets')}</span>
            <strong>{visibleTickets.length}<small>张</small></strong>
          </div>
          <span className="ticket-metric-divider" aria-hidden="true" />
          <div className="ticket-metric-item">
            <span className="ticket-metric-label">{t('合计花费', 'Total')}</span>
            <strong>¥{totalCost.toFixed(1)}</strong>
          </div>
          <span className="ticket-metric-divider" aria-hidden="true" />
          <div className="ticket-metric-item">
            <span className="ticket-metric-label">{t('估算里程', 'Distance')}</span>
            <strong>{totalKm > 0 ? totalKm : '--'}<small>{totalKm > 0 ? 'km' : ''}</small></strong>
          </div>
        </div>

        <div className="ticket-wallet-toolbar">
          {!lockedTripId && (
            <div className="ticket-group-picker">
              <ThemedSelect
                value={selectedGroup}
                title={t('按出行筛选票据', 'Filter by Trip')}
                options={groupOptions}
                onChange={setSelectedGroup}
              />
            </div>
          )}
          <div className="ticket-view-tabs is-full" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'wallet'}
              className={subView === 'wallet' ? 'is-active' : ''}
              onClick={() => setSubView('wallet')}
            >
              <TicketSvgIcon name="ticket" size={14} /> {t('拟物票夹', 'Tickets')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'route'}
              className={subView === 'route' ? 'is-active' : ''}
              onClick={() => setSubView('route')}
            >
              <TicketSvgIcon name="route" size={14} /> {t('出行路线图', 'Route Map')}
            </button>
          </div>
          <div className="ticket-export-actions is-balanced is-triple">
            <button type="button" className="primary ticket-icon-btn" onClick={() => openNewEditor('train')}>
              <TicketSvgIcon name="plus" size={14} />
              <span>{t('记一张票', 'Add Ticket')}</span>
            </button>
            <button
              type="button"
              className="secondary ticket-icon-btn"
              disabled={batchRunning || parsingShot}
              onClick={() => batchQuickInputRef.current?.click()}
            >
              <TicketSvgIcon name="scan" size={14} />
              <span>{t('批量识票', 'Batch Scan')}</span>
            </button>
            {subView === 'wallet' ? (
              <button
                type="button"
                className="secondary ticket-icon-btn"
                disabled={exporting || visibleTickets.length === 0}
                onClick={() => void handleExportCollage()}
              >
                <TicketSvgIcon name="collage" size={14} />
                <span>{t('导出长图', 'Collage')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="secondary ticket-icon-btn"
                disabled={exporting || routeSegments.length === 0}
                onClick={() => void handleExportRouteMap()}
              >
                <TicketSvgIcon name="download" size={14} />
                <span>{t('保存海报', 'Poster')}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 添加 / 编辑票据表单 */}
      {editorOpen && (
        <div className="card ticket-editor-card is-polished">
          <div className="ticket-editor-head">
            <div className="ticket-editor-head-copy">
              <span className="ticket-editor-kicker">{editingId ? 'EDIT TICKET' : batchItems.length > 0 ? 'BATCH TICKET IMPORT' : 'SMART TICKET ENTRY'}</span>
              <h3>
                {editingId
                  ? t('编辑票据', 'Edit Ticket')
                  : batchItems.length > 0
                    ? t(`批量导入出行票据（${batchItems.length} 项）`, `Batch Import (${batchItems.length})`)
                    : t('添加一张出行票据', 'Add Travel Ticket')}
              </h3>
            </div>
            <button type="button" className="ticket-editor-close" onClick={closeEditor}>
              {t('取消', 'Cancel')}
            </button>
          </div>

          {batchItems.length === 0 && (
            <div className="ticket-kind-chips">
              {TICKET_KINDS.map((kind) => {
                const meta = TICKET_KIND_META[kind];
                return (
                  <button
                    key={kind}
                    type="button"
                    className={`ticket-kind-chip${draft.kind === kind ? ' is-active' : ''}`}
                    onClick={() => {
                      setDraft((prev) => ({ ...prev, kind }));
                      setLookupStatus('');
                      setLookupError('');
                      setLookupStops([]);
                    }}
                  >
                    <TicketSvgIcon name={KIND_ICON_MAP[kind]} size={14} />
                    <span>{meta.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* 智能识票区：支持单张/多选批量电子截图 + 蓝/红纸质火车票拍照 */}
          <div className={`ticket-scan-zone${parsingShot || batchRunning ? ' is-scanning' : ''}${scanError ? ' is-error' : ''}${scanBadges.length > 0 || readyBatchItems.length > 0 ? ' is-success' : ''}`}>
            <input
              ref={shotInputRef}
              type="file"
              accept="image/*"
              multiple={!editingId}
              hidden
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : null;
                e.target.value = '';
                void parseTicketFiles(files);
              }}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : null;
                e.target.value = '';
                void parseTicketFiles(files);
              }}
            />

            <div className="ticket-scan-main">
              {scanPreviewUrl && batchItems.length === 0 ? (
                <div className="ticket-scan-thumb">
                  <img src={scanPreviewUrl} alt="已选票据预览" />
                  {parsingShot && <span className="ticket-scan-beam" aria-hidden="true" />}
                </div>
              ) : (
                <div className="ticket-scan-emblem" aria-hidden="true">
                  <TicketSvgIcon name="scan" size={22} />
                </div>
              )}

              <div className="ticket-scan-copy">
                <strong>
                  {batchRunning
                    ? t(`正在批量识别（${doneBatchCount}/${batchItems.length}）…`, `Batch scanning (${doneBatchCount}/${batchItems.length})…`)
                    : parsingShot
                      ? t('正在识别票面信息…', 'Scanning ticket…')
                      : t('智能识票 · 支持多图批量上传', 'Smart Scan · Single or Batch Upload')}
                </strong>
                <p>
                  {batchRunning
                    ? t('逐张增强识别中，完成后可勾选并一键收入票夹', 'Scanning tickets one by one; review and import all in one tap')
                    : parsingShot
                      ? (scanStatus || t('正在增强票面文字并提取字段…', 'Enhancing contrast and reading text…'))
                      : editingId
                        ? t('支持 12306/携程/美团/飞猪/华住/亚朵等订单截图、蓝/红纸质火车票与登机牌', 'Supports 12306, Ctrip, Meituan, Fliggy screenshots & paper train tickets')
                        : t('可一次多选最多 20 张截图或车票照片批量识别（12306/携程/美团/飞猪/华住/纸质票）', 'Select up to 20 screenshots or paper ticket photos at once for batch OCR')}
                </p>
              </div>

              <div className="ticket-scan-actions">
                <button
                  type="button"
                  className="ticket-scan-btn is-primary"
                  disabled={parsingShot || batchRunning || lookingUp}
                  onClick={() => shotInputRef.current?.click()}
                >
                  <TicketSvgIcon name="scan" size={14} />
                  <span>
                    {batchItems.length > 0
                      ? t('继续添图', 'Add More')
                      : editingId
                        ? (scanPreviewUrl ? t('重新选图', 'Rescan') : t('选图识票', 'Upload'))
                        : t('选图 / 批量', 'Upload / Batch')}
                  </span>
                </button>
                <button
                  type="button"
                  className="ticket-scan-btn"
                  disabled={parsingShot || batchRunning || lookingUp}
                  onClick={() => cameraInputRef.current?.click()}
                >
                  <TicketSvgIcon name="camera" size={14} />
                  <span>{t('拍纸质票', 'Camera')}</span>
                </button>
              </div>
            </div>

            {scanStatus && !parsingShot && !batchRunning && !scanError && (
              <div className="ticket-scan-feedback is-ok">
                <div className="ticket-scan-feedback-head">
                  <TicketSvgIcon name="check" size={14} />
                  <span>{scanStatus}</span>
                </div>
                {scanBadges.length > 0 && batchItems.length === 0 && (
                  <div className="ticket-scan-badges">
                    {scanBadges.map((badge, i) => (
                      <span key={`${badge}-${i}`} className="ticket-scan-badge">{badge}</span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {scanError && (
              <div className="ticket-scan-feedback is-fail">
                <div className="ticket-scan-feedback-head">
                  <TicketSvgIcon name="alert" size={14} />
                  <span>{scanError}</span>
                </div>
                <small>{t('小贴士：纸质车票尽量拍平、避免强反光，或裁切至票面区域后再试。', 'Tip: Keep paper tickets flat with even light, or crop to the ticket area.')}</small>
              </div>
            )}
          </div>

          {/* 批量识票结果队列 */}
          {batchItems.length > 0 && (
            <div className="ticket-batch-panel">
              <div className="ticket-batch-head">
                <div className="ticket-batch-summary">
                  <strong>
                    {batchRunning
                      ? t(`批量识别中：已完成 ${doneBatchCount} / ${batchItems.length}`, `Scanning ${doneBatchCount} / ${batchItems.length}`)
                      : t(
                        `已识别 ${readyBatchItems.length} 张可导入${failedBatchCount > 0 ? ` · ${failedBatchCount} 张失败` : ''}`,
                        `${readyBatchItems.length} ready${failedBatchCount > 0 ? ` · ${failedBatchCount} failed` : ''}`,
                      )}
                  </strong>
                  {readyBatchItems.length > 0 && !batchRunning && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        const allSelected = selectedBatchCount === readyBatchItems.length;
                        setBatchItems((prev) =>
                          prev.map((item) => (item.status === 'ready' ? { ...item, selected: !allSelected } : item)),
                        );
                      }}
                    >
                      {selectedBatchCount === readyBatchItems.length ? t('取消全选', 'Unselect All') : t('全选', 'Select All')}
                    </button>
                  )}
                </div>
                <div className="ticket-batch-head-actions">
                  {batchRunning ? (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        batchCancelRef.current = true;
                      }}
                    >
                      {t('停止识别', 'Stop')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setBatchItems([]);
                        setScanStatus('');
                      }}
                    >
                      {t('清空列表', 'Clear')}
                    </button>
                  )}
                </div>
              </div>

              <div className="ticket-batch-list">
                {batchItems.map((item) => {
                  const kind = item.draft?.kind ?? 'train';
                  return (
                    <div
                      key={item.id}
                      className={`ticket-batch-item is-${item.status}${item.selected ? ' is-selected' : ''}`}
                    >
                      <label className="ticket-batch-check">
                        <input
                          type="checkbox"
                          disabled={item.status !== 'ready'}
                          checked={item.status === 'ready' && item.selected}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setBatchItems((prev) =>
                              prev.map((x) => (x.id === item.id ? { ...x, selected: checked } : x)),
                            );
                          }}
                        />
                      </label>
                      <div className="ticket-batch-thumb">
                        {item.previewUrl ? (
                          <img src={item.previewUrl} alt={item.fileName} />
                        ) : (
                          <TicketSvgIcon name="scan" size={16} />
                        )}
                        {item.status === 'scanning' && <span className="ticket-scan-beam" aria-hidden="true" />}
                      </div>
                      <div className="ticket-batch-info">
                        <div className="ticket-batch-title">
                          {item.status === 'ready' && (
                            <span className="ticket-batch-kind-pill">
                              <TicketSvgIcon name={KIND_ICON_MAP[kind]} size={12} />
                              {TICKET_KIND_META[kind].label}
                            </span>
                          )}
                          <strong>{formatBatchItemTitle(item)}</strong>
                        </div>
                        {item.status === 'ready' && item.badges && item.badges.length > 0 && (
                          <div className="ticket-scan-badges">
                            {item.badges.map((badge, bi) => (
                              <span key={`${item.id}-${bi}`} className="ticket-scan-badge">{badge}</span>
                            ))}
                          </div>
                        )}
                        {item.status === 'pending' && (
                          <small className="ticket-batch-status">{item.stageText || t('排队等待识别…', 'Queued…')}</small>
                        )}
                        {item.status === 'scanning' && (
                          <small className="ticket-batch-status is-active">{item.stageText || t('正在识别票面…', 'Scanning…')}</small>
                        )}
                        {item.status === 'error' && (
                          <small className="ticket-batch-status is-error">{item.error || t('识别失败', 'Failed')}</small>
                        )}
                      </div>
                      <div className="ticket-batch-item-actions">
                        {item.status === 'ready' && !batchRunning && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => handleLoadBatchItemToForm(item)}
                          >
                            {t('细改', 'Edit')}
                          </button>
                        )}
                        {item.status === 'error' && item.file && !batchRunning && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => handleRetryBatchItem(item.id)}
                          >
                            {t('重试', 'Retry')}
                          </button>
                        )}
                        {item.status !== 'scanning' && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => setBatchItems((prev) => prev.filter((x) => x.id !== item.id))}
                          >
                            {t('移除', 'Remove')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {!lockedTripId && (
                <div className="ticket-batch-trip-row">
                  <label>
                    {t('批量归属旅行（可选）', 'Assign Trip (optional)')}
                    <ThemedSelect
                      value={draft.tripId ?? ''}
                      title={t('选择归属旅行', 'Select Trip')}
                      options={[
                        { value: '', label: t('不关联已有旅行（自定义出行名）', 'Custom trip name') },
                        ...trips.map((trip) => ({ value: trip.id, label: `${trip.title} · ${trip.startDate}` })),
                      ]}
                      onChange={(val) => {
                        const found = trips.find((item) => item.id === val);
                        setDraft((prev) => ({
                          ...prev,
                          tripId: val || null,
                          tripLabel: found ? found.title : prev.tripLabel,
                        }));
                      }}
                    />
                  </label>
                  {!draft.tripId && (
                    <label>
                      {t('出行分组名（生成同次路线图）', 'Trip Group Name')}
                      <input
                        value={draft.tripLabel}
                        placeholder={t('例如：2026 春日南京行', 'e.g. Nanjing Weekend')}
                        onChange={(e) => setDraft((prev) => ({ ...prev, tripLabel: e.target.value }))}
                      />
                    </label>
                  )}
                </div>
              )}

              <div className="ticket-editor-actions">
                <button type="button" className="secondary" onClick={closeEditor}>
                  {t('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  className="primary ticket-icon-btn"
                  disabled={batchRunning || selectedBatchCount === 0}
                  onClick={handleSaveBatchTickets}
                >
                  <TicketSvgIcon name="ticket" size={15} />
                  <span>
                    {batchRunning
                      ? t(`正在识别（${doneBatchCount}/${batchItems.length}）…`, `Scanning (${doneBatchCount}/${batchItems.length})…`)
                      : t(`全部收入票夹（${selectedBatchCount} 张）`, `Import Selected (${selectedBatchCount})`)}
                  </span>
                </button>
              </div>
            </div>
          )}

          {batchItems.length === 0 && (
          <>

          <div className="entry-form ticket-editor-grid">
            {(draft.kind === 'train' || draft.kind === 'flight') && (
              <label className="ticket-editor-span">
                {draft.kind === 'train' ? t('车次（支持联网查时刻与参考价）', 'Train No. (Online Lookup)') : t('航班号（支持联网查起降与时刻）', 'Flight No. (Online Lookup)')}
                <div className="ticket-code-lookup-row">
                  <input
                    value={draft.code}
                    placeholder={draft.kind === 'train' ? '输入车次如 D958 / G128，一键查时刻与票价' : '输入航班号如 MU5801，一键查机场与时刻'}
                    onChange={(e) => setDraft((prev) => ({ ...prev, code: e.target.value }))}
                  />
                  <button
                    type="button"
                    className="secondary ticket-lookup-btn"
                    disabled={lookingUp || !draft.code.trim()}
                    onClick={() => void lookupByCode()}
                  >
                    {lookingUp
                      ? t('查询中…', 'Searching…')
                      : draft.kind === 'train'
                        ? t('联网查时刻', 'Lookup')
                        : t('联网查航班', 'Lookup')}
                  </button>
                </div>
                {lookupStatus && <small className="ticket-lookup-hint">{lookupStatus}</small>}
                {lookupStops.length >= 2 && (
                  <div className="ticket-stop-picker-row">
                    <ThemedSelect
                      value={lookupStops.includes(draft.fromPlace) ? draft.fromPlace : ''}
                      title={t('选择出发站', 'Select Departure Station')}
                      placeholder={t('从经停站选出发站…', 'Pick departure…')}
                      options={lookupStops.map((s) => ({ value: s, label: `出发：${s}` }))}
                      onChange={(nextFrom) => {
                        setDraft((prev) => ({ ...prev, fromPlace: nextFrom }));
                        if (nextFrom && draft.toPlace && nextFrom !== draft.toPlace) {
                          void lookupByCode(nextFrom, draft.toPlace);
                        }
                      }}
                    />
                    <ThemedSelect
                      value={lookupStops.includes(draft.toPlace) ? draft.toPlace : ''}
                      title={t('选择到达站', 'Select Arrival Station')}
                      placeholder={t('从经停站选到达站…', 'Pick arrival…')}
                      options={lookupStops.map((s) => ({ value: s, label: `到达：${s}` }))}
                      onChange={(nextTo) => {
                        setDraft((prev) => ({ ...prev, toPlace: nextTo }));
                        if (draft.fromPlace && nextTo && draft.fromPlace !== nextTo) {
                          void lookupByCode(draft.fromPlace, nextTo);
                        }
                      }}
                    />
                  </div>
                )}
                {lookupError && <small className="ticket-lookup-hint is-error">{lookupError}</small>}
              </label>
            )}

            {/* 起终点配对卡片（交通票）或 酒店/景点专属字段 */}
            {draft.kind === 'hotel' ? (
              <>
                <label className="ticket-editor-span">
                  {t('酒店 / 民宿名称', 'Hotel / Homestay Name')}
                  <input
                    value={draft.toPlace}
                    placeholder={kindMeta.toPlaceholder}
                    onChange={(e) => setDraft((prev) => ({ ...prev, toPlace: e.target.value }))}
                  />
                </label>
                <label className="ticket-editor-span">
                  {t('所在城市 / 商圈（可选）', 'City / District (optional)')}
                  <input
                    value={draft.fromPlace}
                    placeholder={kindMeta.fromPlaceholder}
                    onChange={(e) => setDraft((prev) => ({ ...prev, fromPlace: e.target.value }))}
                  />
                </label>
              </>
            ) : draft.kind !== 'ticket' ? (
              <div className="ticket-route-pair-card ticket-editor-span">
                <label className="ticket-route-pair-field">
                  <span>{draft.kind === 'toll' ? t('入口收费站 / 出发城', 'Entry / Origin') : t('出发地 / 车站 / 机场', 'Departure')}</span>
                  <input
                    value={draft.fromPlace}
                    placeholder={kindMeta.fromPlaceholder}
                    onChange={(e) => setDraft((prev) => ({ ...prev, fromPlace: e.target.value }))}
                  />
                </label>
                <button
                  type="button"
                  className="ticket-route-swap-btn"
                  title={t('互换出发地与目的地', 'Swap departure and destination')}
                  aria-label={t('互换出发地与目的地', 'Swap departure and destination')}
                  onClick={() => setDraft((prev) => ({ ...prev, fromPlace: prev.toPlace, toPlace: prev.fromPlace }))}
                >
                  <TicketSvgIcon name="swap" size={15} />
                </button>
                <label className="ticket-route-pair-field">
                  <span>{draft.kind === 'toll' ? t('出口收费站 / 到达城', 'Exit / Destination') : t('目的地 / 车站 / 机场', 'Destination')}</span>
                  <input
                    value={draft.toPlace}
                    placeholder={kindMeta.toPlaceholder}
                    onChange={(e) => setDraft((prev) => ({ ...prev, toPlace: e.target.value }))}
                  />
                </label>
              </div>
            ) : (
              <>
                <label>
                  {t('所在城市 / 区域', 'City / Area')}
                  <input
                    value={draft.fromPlace}
                    placeholder={kindMeta.fromPlaceholder}
                    onChange={(e) => setDraft((prev) => ({ ...prev, fromPlace: e.target.value }))}
                  />
                </label>
                <label>
                  {t('景点 / 场馆名称', 'Attraction / Venue')}
                  <input
                    value={draft.toPlace}
                    placeholder={kindMeta.toPlaceholder}
                    onChange={(e) => setDraft((prev) => ({ ...prev, toPlace: e.target.value }))}
                  />
                </label>
              </>
            )}

            <div className="ticket-pair-row ticket-editor-span">
              <label>
                {draft.kind === 'hotel' ? t('入住日期', 'Check-in Date') : t('出行日期', 'Date')}
                <ThemedDatePicker
                  value={draft.date}
                  title={draft.kind === 'hotel' ? t('选择入住日期', 'Select Check-in Date') : t('选择票据日期', 'Select Ticket Date')}
                  onChange={(val) => setDraft((prev) => ({ ...prev, date: val }))}
                />
              </label>
              {draft.kind === 'hotel' ? (
                <label>
                  {t('离店日期（可选）', 'Check-out Date')}
                  <ThemedDatePicker
                    value={draft.endDate || ''}
                    title={t('选择离店日期', 'Select Check-out Date')}
                    onChange={(val) => setDraft((prev) => ({ ...prev, endDate: val }))}
                  />
                </label>
              ) : (
                <label>
                  {t('出发时间（可选）', 'Time')}
                  <input
                    value={draft.time}
                    placeholder="如 11:56"
                    onChange={(e) => setDraft((prev) => ({ ...prev, time: e.target.value }))}
                  />
                </label>
              )}
            </div>

            {draft.kind !== 'train' && draft.kind !== 'flight' && (
              <label className="ticket-editor-span">
                {kindMeta.codeLabel}
                <input
                  value={draft.code}
                  placeholder={kindMeta.codePlaceholder}
                  onChange={(e) => setDraft((prev) => ({ ...prev, code: e.target.value }))}
                />
              </label>
            )}

            <label>
              {t('金额 / 票价（元）', 'Price (CNY)')}
              <input
                type="number"
                min="0"
                step="0.01"
                value={priceText}
                placeholder="如 330"
                onChange={(e) => setPriceText(e.target.value)}
              />
            </label>
            <label>
              {kindMeta.seatLabel}
              <input
                value={draft.seatOrGate}
                placeholder={kindMeta.seatPlaceholder}
                onChange={(e) => setDraft((prev) => ({ ...prev, seatOrGate: e.target.value }))}
              />
            </label>

            <div className="ticket-editor-divider ticket-editor-span">
              <span>{t('归属与补充信息', 'Trip & Details')}</span>
            </div>

            {!lockedTripId && (
              <label>
                {t('归属旅行（可选）', 'Linked Trip (optional)')}
                <ThemedSelect
                  value={draft.tripId ?? ''}
                  title={t('选择归属旅行', 'Select Trip')}
                  options={[
                    { value: '', label: t('不关联已有旅行（自定义出行名）', 'Custom trip name') },
                    ...trips.map((trip) => ({ value: trip.id, label: `${trip.title} · ${trip.startDate}` })),
                  ]}
                  onChange={(val) => {
                    const found = trips.find((item) => item.id === val);
                    setDraft((prev) => ({
                      ...prev,
                      tripId: val || null,
                      tripLabel: found ? found.title : prev.tripLabel,
                    }));
                  }}
                />
              </label>
            )}
            {!lockedTripId && !draft.tripId && (
              <label>
                {t('出行分组名（生成同次路线图）', 'Trip Group Name')}
                <input
                  value={draft.tripLabel}
                  placeholder={t('例如：2026 春日南京行', 'e.g. Nanjing Weekend')}
                  onChange={(e) => setDraft((prev) => ({ ...prev, tripLabel: e.target.value }))}
                />
              </label>
            )}
            <label>
              {kindMeta.passengerLabel}
              <input
                value={draft.passenger}
                placeholder={kindMeta.passengerPlaceholder}
                onChange={(e) => setDraft((prev) => ({ ...prev, passenger: e.target.value }))}
              />
            </label>
            <label className={!lockedTripId && !draft.tripId ? '' : 'ticket-editor-span'}>
              {t('备注（可选）', 'Note (optional)')}
              <input
                value={draft.note}
                placeholder={t('例如：靠窗风景很好 / 报销凭证纪念', 'Optional memory or note')}
                onChange={(e) => setDraft((prev) => ({ ...prev, note: e.target.value }))}
              />
            </label>
          </div>

          <div className="ticket-editor-actions">
            <button type="button" className="secondary" onClick={closeEditor}>
              {t('取消', 'Cancel')}
            </button>
            <button type="button" className="primary ticket-icon-btn" onClick={handleSaveTicket}>
              <TicketSvgIcon name="ticket" size={15} />
              <span>{editingId ? t('保存修改', 'Save Changes') : t('收入票夹', 'Save to Wallet')}</span>
            </button>
          </div>
          </>
          )}
        </div>
      )}

      {/* 视图 1：直接实时预览高清拟物票据 + 自动生成的出行路线图 */}
      {subView === 'wallet' && (
        visibleTickets.length === 0 ? (
          <div className="card ticket-empty-state">
            <TicketWalletHeroArt />
            <h3>{t('出行票夹还是空的', 'Your Ticket Wallet is Empty')}</h3>
            <p className="muted">
              {t(
                '记下本次出行的车票、机票或高速过路费，马上直接呈现高清拟物票据与专属出行路线图。',
                'Record train tickets, flights, or highway tolls to preview skeuomorphic stubs and your trip route map.',
              )}
            </p>
            <div className="ticket-quick-add-row">
              <button type="button" className="primary ticket-icon-btn" onClick={() => batchQuickInputRef.current?.click()}>
                <TicketSvgIcon name="scan" size={15} /><span>{t('批量识票导入', 'Batch Scan')}</span>
              </button>
              <button type="button" className="secondary ticket-icon-btn" onClick={() => openNewEditor('train')}>
                <TicketSvgIcon name="train" size={15} /><span>记一张高铁票</span>
              </button>
              <button type="button" className="secondary ticket-icon-btn" onClick={() => openNewEditor('flight')}>
                <TicketSvgIcon name="flight" size={15} /><span>记一张登机牌</span>
              </button>
              <button type="button" className="secondary ticket-icon-btn" onClick={() => openNewEditor('hotel')}>
                <TicketSvgIcon name="hotel" size={15} /><span>记一晚酒店</span>
              </button>
              <button type="button" className="secondary ticket-icon-btn" onClick={() => openNewEditor('toll')}>
                <TicketSvgIcon name="toll" size={15} /><span>记一笔过路费</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {routeSegments.length > 0 && (
              <div className="ticket-inline-route-card">
                <div className="ticket-inline-route-head">
                  <div className="ticket-inline-route-title">
                    <TicketSvgIcon name="route" size={15} />
                    <strong>{t('本次出行路线图', 'Trip Route Map')}</strong>
                    <span className="muted">
                      {t(`已自动串联 ${routeSegments.length} 程 · 约 ${totalKm} km`, `${routeSegments.length} legs · ~${totalKm} km`)}
                    </span>
                  </div>
                  <div className="ticket-inline-route-actions">
                    <button
                      type="button"
                      className="text-button"
                      disabled={exporting}
                      onClick={() => void handleExportRouteMap()}
                    >
                      {t('保存海报', 'Poster')}
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      aria-expanded={inlineRouteOpen}
                      onClick={() => setInlineRouteOpen((prev) => !prev)}
                    >
                      {inlineRouteOpen ? t('收起路线图 ↑', 'Hide Map ↑') : t('展开路线图 ↓', 'Show Map ↓')}
                    </button>
                  </div>
                </div>
                {inlineRouteOpen && (
                  <div className="ticket-inline-route-body">
                    <TicketRouteSvgPreview tickets={visibleTickets} onAddTicket={() => openNewEditor('train')} />
                  </div>
                )}
              </div>
            )}
            <div className="live-skeuo-grid">
              {visibleTickets.map((ticket) => (
                <article key={ticket.id} className="live-skeuo-item">
                  <LiveSkeuoTicketImage ticket={ticket} onClick={() => void handleExportSingle(ticket)} />
                  <div className="live-skeuo-item-bar">
                    <span className="live-skeuo-item-tag">
                      <TicketSvgIcon name={KIND_ICON_MAP[ticket.kind]} size={13} />
                      <span>{ticket.tripLabel || TICKET_KIND_META[ticket.kind].label}</span>
                    </span>
                    <div className="skeuo-actions">
                      <button type="button" className="secondary ticket-icon-btn" disabled={exporting} onClick={() => void handleExportSingle(ticket)}>
                        <TicketSvgIcon name="download" size={13} /><span>保存原图</span>
                      </button>
                      <button type="button" className="text-button" onClick={() => openEditEditor(ticket)}>编辑</button>
                      <button type="button" className="text-button" onClick={() => handleDeleteTicket(ticket.id)}>删除</button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </>
        )
      )}

      {/* 视图 2：出行路线图 */}
      {subView === 'route' && (
        <div className="ticket-route-panel">
          {routeSegments.length > 0 && (
            <div className="ticket-route-panel-head">
              <h3>{activeGroupTitle} · {t('出行路线图', 'Trip Route Map')}</h3>
              <p className="muted">
                共串联 {routeSegments.length} 程交通 · 参考总里程约 {totalKm} km · 合计 ¥{totalCost.toFixed(1)}
              </p>
            </div>
          )}

          <TicketRouteSvgPreview tickets={visibleTickets} onAddTicket={() => openNewEditor('train')} />

          {routeSegments.length > 0 && (
            <ol className="ticket-route-timeline">
              {routeSegments.map((seg, idx) => (
                <li key={seg.ticket.id}>
                  <span className="ticket-route-step">{idx + 1}</span>
                  <div className="ticket-route-seg-copy">
                    <strong>
                      {seg.ticket.fromPlace} → {seg.ticket.toPlace}
                      {seg.ticket.code ? ` · ${seg.ticket.code}` : ''}
                    </strong>
                    <small>
                      {seg.ticket.date} {seg.ticket.time} · 约 {seg.distanceKm} km · ¥{Number(seg.ticket.price || 0).toFixed(1)}
                      {seg.ticket.seatOrGate ? ` · ${seg.ticket.seatOrGate}` : ''}
                    </small>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {/* 高清拟物图 / 海报预览与下载弹窗 */}
      {preview && (
        <div className="dialog-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreview(null); }}>
          <div className="dialog ticket-preview-dialog" role="dialog" aria-modal="true" aria-label={preview.title}>
            <div className="card-heading">
              <h3>{preview.title}</h3>
              <button type="button" className="text-button" onClick={() => setPreview(null)}>关闭</button>
            </div>
            <div className="ticket-preview-stage">
              <img src={preview.dataUrl} alt={preview.title} />
            </div>
            <p className="muted" style={{ fontSize: 12.5, textAlign: 'center', margin: '6px 0 0' }}>
              手机端可直接长按上方图片保存到相册，或点击下方按钮下载 PNG 原图
            </p>
            <div className="dialog-actions" style={{ justifyContent: 'center', marginTop: 10 }}>
              <button
                type="button"
                className="primary ticket-icon-btn"
                onClick={() => {
                  downloadBlob(preview.blob, preview.fileName);
                  onNotice(`已导出 ${preview.fileName}`);
                }}
              >
                <TicketSvgIcon name="download" size={15} />
                <span>下载高清 PNG</span>
              </button>
              <button type="button" className="secondary" onClick={() => setPreview(null)}>完成</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
