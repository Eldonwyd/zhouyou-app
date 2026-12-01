import type { BookingKind, BookingRecord } from './planner-types.ts';
import { createLocalId } from './utils.ts';
import { CHINA_PLACE_COORDS } from './china-places.ts';

const SORTED_CHINA_PLACES = Object.keys(CHINA_PLACE_COORDS).sort((a, b) => b.length - a.length);

const TRAIN_CODE = /\b(?:[GCDZTKYS]\s?\d{1,4}|\d{4}(?=\s*次))\b/gi;
// 中国及常见国际航司二字代码（避免把座位号、登机口、票号或流水号误判为航班号）
const KNOWN_AIRLINE_CODES = new Set([
  'CA', 'MU', 'CZ', 'HU', 'MF', '3U', 'ZH', 'SC', 'FM', 'HO', '9C', 'JD', 'KN', 'GS', 'PN', 'EU',
  'TV', 'G5', 'DZ', 'AQ', 'BK', '8L', 'KY', 'UQ', 'RY', 'QW', 'DR', 'Y8', 'GJ', 'NS', 'JR', 'FU',
  'GT', '9H', 'OQ', 'GX', 'CN', 'LT', 'A6', 'CX', 'HX', 'UO', 'NX', 'CI', 'BR', 'JX', 'SQ', 'TR',
  'JL', 'NH', 'KE', 'OZ', 'TG', 'VN', 'MH', 'AK', 'PR', 'EK', 'QR', 'EY', 'TK', 'LH', 'AF', 'KL',
  'BA', 'UA', 'AA', 'DL', 'AC', 'QF', 'NZ', 'SU',
]);
const FLIGHT_CODE_GENERIC = /\b(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{3,4}\b/gi;
const DATE = /(?<![\d¥￥.])(?:(20\d{2})([-./年])\s*)?(\d{1,2})([-./月])\s*(\d{1,2})(?:日|号)?(?!\d)/g;
const DECIMAL_UNIT_SUFFIX = /^\s*(?:分|米|m|M|km|KM|公里|万|折|元|平|㎡|m²|星|小时|h|H|%|倍|层|楼|人|间|晚|斤|克|kg|KG|寸|cm|CM)/;
const ENG_MONTHS: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};
const ENG_DATE = /\b(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:\s*(20\d{2}|\d{2}))?\b/gi;
const TIME = /\b(?:[01]?\d|2[0-3])[:：][0-5]\d\b/g;

const PAPER_TICKET_CUE = /检票口|报销凭证|仅用于纪念|退票改签|限乘当日当次车|新空调|二等座|一等座|商务座|特等座|一等卧|二等卧|动卧|高级软卧|软卧|硬卧|软座|硬座|无座|\d{1,2}:\d{2}\s*开/;
const FLIGHT_CUE = /航班|登机牌|航空|起飞机场|到达机场|国际机场|机场|航站楼|登机口|值机|经济舱|公务舱|头等舱|超级经济舱|机票|电子客票|行程单|国航|东航|南航|海航|厦航|川航|深航|山航|春秋|吉祥|首都航|成都航|华夏航|祥鹏|昆明航|西部航|天津航|长龙|瑞丽|青岛航|东海航|奥凯|九元|中联航|\b(?:BOARDING\s*PASS|FLIGHT|GATE|TERMINAL|AIRLINES?|AIRWAYS|CABIN|ETKT|E-TICKET)\b/i;
const HOTEL_CUE = /酒店|民宿|客栈|宾馆|饭店|青旅|青年旅舍|度假村|山庄|公寓|别院|美宿|公馆|入住|离店|退房|房型|房费|入住人|确认号|大床房|双床房|标间|标准间|家庭房|亲子房|套房|含双早|含单早|含早|不含早|无早|共\s*\d{1,2}\s*晚|\d{1,2}\s*间\s*\d{1,2}\s*晚|华住|全季|汉庭|桔子|亚朵|维也纳|麗枫|丽枫|希岸|如家|锦江|万豪|希尔顿|洲际|凯悦|香格里拉|花间堂|格林豪泰|尚客优|城市便捷/;
const STRONG_HOTEL_CUE = /(?:酒店订单|民宿订单|客栈订单|住宿订单|入住凭证|酒店确认单|百度地图酒店|高德酒店|房费|入住人|共\s*\d{1,2}\s*晚|\d{1,2}\s*间\s*\d{1,2}\s*晚|大床房|双床房|标准间|标间|家庭房|亲子房|含双早|含单早|不含早|无早|(?:入住|到店)[\s\S]{0,60}(?:离店|退房|晚|房型))/;
const HOTEL_APP_NOISE = /^(?:携程酒店|美团酒店|美团民宿|飞猪酒店|去哪儿酒店|同程酒店|百度地图酒店|百度酒店|百度地图|高德地图酒店|高德酒店|高德地图|抖音酒店|携程旅行|飞猪旅行|去哪儿网|同程旅行|酒店订单|酒店详情|酒店信息|酒店地址|酒店电话|酒店评价|酒店政策|酒店预订|预订酒店|酒店确认单|酒店攻略|查看酒店|联系酒店|导航去酒店|导航到店|打车去酒店|住宿订单|民宿订单|客栈订单|入住凭证|入住信息|入离日期|入离时间|预订信息|费用明细|我的订单|订单详情|订单已确认|预订成功|待入住|已入住|已完成|已取消)$/;
const HOTEL_PREFIX_NOISE = /^(?:已确认|待入住|已入住|已完成|已取消|预订成功|下单成功|支付成功|待支付|在线付|到店付|百度地图|高德地图|携程酒店|携程旅行|携程|美团酒店|美团民宿|美团|飞猪酒店|飞猪旅行|飞猪|去哪儿酒店|去哪儿|同程酒店|同程|抖音酒店|抖音|酒店订单|住宿订单|民宿订单|订单详情|精选|推荐|热卖|特惠|酒店)[:：\s·|｜-]*/;
const HOTEL_BRAND_RE = /((?:全季|汉庭优佳|汉庭|桔子水晶|桔子|漫心|亚朵S|亚朵|轻居|维也纳国际|维也纳|麗枫|丽枫|希岸|喆啡|锦江之星|锦江都城|白玉兰|如家商旅|如家精选|如家派柏|如家|和颐|宜必思|欢朋|希尔顿花园|希尔顿|智选假日|皇冠假日|假日|万豪|万枫|万怡|喜来登|威斯汀|洲际|凯悦|香格里拉|开元名都|开元|金陵饭店|花间堂|松赞|裸心|格林豪泰|格林东方|尚客优|城市便捷|柏曼|宜尚|康铂|凯里亚德|美居|诺富特|索菲特|铂尔曼|华美达|温德姆|速8|布丁|海友|你好酒店|星程|美仑|秋果|兰欧|美豪丽致|美豪|君澜|逸扉|莫泰|青皮树|贝壳|7天优品|7天)[\u3400-\u9fffA-Za-z0-9·\-]{0,18}(?:[（(][^）)]{1,26}[）)]?|[·\-][\u3400-\u9fffA-Za-z0-9]{2,14}店)?)/;
const HOTEL_NAME_RE = /([\u3400-\u9fffA-Za-z0-9·\-]{2,26}(?:酒店式公寓|套房酒店|温泉酒店|度假酒店|国际酒店|精品酒店|商务酒店|电竞酒店|影音酒店|大?酒店|宾馆|饭店|民宿|客栈|青旅|青年旅舍|度假村|山庄|公寓|别院|美宿|公馆|行馆|会馆|旅馆|旅社)(?:[（(][^）)]{1,26}[）)]?|[·\-][\u3400-\u9fffA-Za-z0-9]{2,14}店)?)/;
const ROOM_TYPE_RE = /([\u3400-\u9fffA-Za-z0-9·\-（）()]{1,22}(?:大床房|双床房|标间|标准间|家庭房|亲子房|套房|行政房|商务房|豪华房|高级房|精品房|精选房|特惠房|观景房|海景房|江景房|影音房|电竞房|零压房|轻享房|雅致房|臻选房|尊享房|舒适房|静谧房|悦享房|舒享房|主题房|圆床房|麻将房|钟点房|午休房|榻榻米|单人间|双人间|三人间|复式|LOFT|loft|Loft|(?:精选|高级|豪华|舒适|影音|零压|雅致|轻享|静谧|臻选|尊享|商务|景观|观景)(?:大床|双床)))/;
const BREAKFAST_RE = /(?:含双早|含单早|含双份早餐|含单份早餐|含早餐|含早|不含早|无早|双早|单早)/;
const BOILERPLATE_LINE = /报销凭证|遗失不补|退票改签|交回车站|仅用于纪念|限乘当日当次车|中国铁路祝您|买票请到|扫码关注|铁路畅行|微信扫一扫/;
const INVALID_STATION_NAME = /^(?:交回车站|回车站|本站|车站|火车站|高铁站|动车站|始发站|到达站|出发站|终到站|上车站|下车站|售票站|地铁站|公交站|汽车站|检票口|报销凭证|退票改签|纪念使用|二等座|一等座|商务座|特等座|硬座|软座|硬卧|软卧|无座|新空调)$/;
const SEAT_CLASS_RE = /(?:商务座|特等座|一等座|二等座|一等卧|二等卧|动卧|高级软卧|软卧|硬卧|软座|硬座|无座)/;
const CABIN_CLASS_RE = /(?:头等舱|公务舱|商务舱|超级经济舱|明珠经济舱|经济舱)/;

/** 常见高铁/铁路大站拼音反查表（当纸质票汉字受底纹干扰出现错字时直接纠偏） */
const PINYIN_STATION_MAP: Record<string, string> = {
  BEIJING: '北京站', BEIJINGNAN: '北京南站', BEIJINGXI: '北京西站', BEIJINGBEI: '北京北站',
  BEIJINGCHAOYANG: '北京朝阳站', BEIJINGFENGTAI: '北京丰台站', QINGHE: '清河站',
  TIANJIN: '天津站', TIANJINXI: '天津西站', TIANJINNAN: '天津南站',
  SHANGHAI: '上海站', SHANGHAIHONGQIAO: '上海虹桥站', SHANGHAINAN: '上海南站', SHANGHAIXI: '上海西站',
  NANJING: '南京站', NANJINGNAN: '南京南站',
  HANGZHOU: '杭州站', HANGZHOUDONG: '杭州东站', HANGZHOUXI: '杭州西站', HANGZHOUNAN: '杭州南站',
  SUZHOU: '苏州站', SUZHOUBEI: '苏州北站', WUXI: '无锡站', WUXIDONG: '无锡东站',
  CHANGZHOU: '常州站', CHANGZHOUBEI: '常州北站', ZHENJIANG: '镇江站', ZHENJIANGNAN: '镇江南站',
  YANGZHOU: '扬州站', YANGZHOUDONG: '扬州东站', NANTONG: '南通站', NANTONGXI: '南通西站',
  XUZHOU: '徐州站', XUZHOUDONG: '徐州东站', LIANYUNGANG: '连云港站', HUAIAN: '淮安站', HUAIANDONG: '淮安东站',
  YANCHENG: '盐城站', SUQIAN: '宿迁站', TAIZHOU: '泰州站', LIANSHUI: '涟水站',
  HEFEI: '合肥站', HEFEINAN: '合肥南站', WUHU: '芜湖站', HUANGSHANBEI: '黄山北站',
  WUHAN: '武汉站', HANKOU: '汉口站', WUCHANG: '武昌站', YICHANGDONG: '宜昌东站', XIANGYANGDONG: '襄阳东站', ENSHI: '恩施站',
  CHANGSHA: '长沙站', CHANGSHANAN: '长沙南站', ZHANGJIAJIEXI: '张家界西站',
  ZHENGZHOU: '郑州站', ZHENGZHOUDONG: '郑州东站', LUOYANGLONGMEN: '洛阳龙门站', KAIFENGBEI: '开封北站',
  JINAN: '济南站', JINANXI: '济南西站', JINANDONG: '济南东站', QINGDAO: '青岛站', QINGDAOBEI: '青岛北站',
  GUANGZHOU: '广州站', GUANGZHOUNAN: '广州南站', GUANGZHOUDONG: '广州东站', GUANGZHOUBAIYUN: '广州白云站',
  SHENZHEN: '深圳站', SHENZHENBEI: '深圳北站', FUTIAN: '福田站', ZHUHAI: '珠海站',
  CHENGDU: '成都站', CHENGDUDONG: '成都东站', CHENGDUNAN: '成都南站', CHENGDUXI: '成都西站',
  CHONGQING: '重庆站', CHONGQINGBEI: '重庆北站', CHONGQINGXI: '重庆西站', SHAPINGBA: '沙坪坝站',
  XIAN: '西安站', XIANBEI: '西安北站',
  KUNMING: '昆明站', KUNMINGNAN: '昆明南站', DALI: '大理站', LIJIANG: '丽江站',
  GUIYANG: '贵阳站', GUIYANGBEI: '贵阳北站', GUIYANGDONG: '贵阳东站',
  NANNING: '南宁站', NANNINGDONG: '南宁东站', GUILIN: '桂林站', GUILINBEI: '桂林北站',
  FUZHOU: '福州站', FUZHOUNAN: '福州南站', XIAMEN: '厦门站', XIAMENBEI: '厦门北站', QUANZHOU: '泉州站',
  NANCHANG: '南昌站', NANCHANGXI: '南昌西站', JINGDEZHENBEI: '景德镇北站', SHANGRAO: '上饶站',
  SHENYANG: '沈阳站', SHENYANGBEI: '沈阳北站', DALIAN: '大连站', DALIANBEI: '大连北站',
  CHANGCHUN: '长春站', CHANGCHUNXI: '长春西站', HAERBIN: '哈尔滨站', HAERBINXI: '哈尔滨西站',
  SHIJIAZHUANG: '石家庄站', TAIYUAN: '太原站', TAIYUANNAN: '太原南站', HUHEHAOTE: '呼和浩特站',
  LANZHOU: '兰州站', LANZHOUXI: '兰州西站', XINING: '西宁站', YINCHUAN: '银川站', WULUMUQI: '乌鲁木齐站',
  NINGBO: '宁波站', WENZHOUNAN: '温州南站', JIAXINGNAN: '嘉兴南站', SHAOXINGBEI: '绍兴北站', JINHUA: '金华站', YIWU: '义乌站',
  HAIKOU: '海口站', HAIKOUDONG: '海口东站', SANYA: '三亚站',
};

/** 中国主要机场三字码（IATA）映射 */
const IATA_AIRPORT_MAP: Record<string, string> = {
  PEK: '北京首都机场', PKX: '北京大兴机场', TSN: '天津滨海机场',
  SHA: '上海虹桥机场', PVG: '上海浦东机场',
  CAN: '广州白云机场', SZX: '深圳宝安机场', ZUH: '珠海金湾机场', SWA: '揭阳潮汕机场',
  HGH: '杭州萧山机场', NGB: '宁波栎社机场', WNZ: '温州龙湾机场',
  NKG: '南京禄口机场', WUX: '无锡硕放机场', CZX: '常州奔牛机场', NTG: '南通兴东机场',
  XUZ: '徐州观音机场', LYG: '连云港花果山机场', HIA: '淮安涟水机场', YNZ: '盐城南洋机场', YTY: '扬州泰州机场',
  HFE: '合肥新桥机场', TXN: '黄山屯溪机场',
  FOC: '福州长乐机场', XMN: '厦门高崎机场', JJN: '泉州晋江机场', WUS: '武夷山机场',
  KHN: '南昌昌北机场', JDZ: '景德镇罗家机场', KOW: '赣州黄金机场',
  TNA: '济南遥墙机场', TAO: '青岛胶东机场', YNT: '烟台蓬莱机场', WEH: '威海大水泊机场', LYI: '临沂启阳机场',
  CGO: '郑州新郑机场', LYA: '洛阳北郊机场',
  WUH: '武汉天河机场', YIH: '宜昌三峡机场', XFN: '襄阳刘集机场', ENH: '恩施许家坪机场',
  CSX: '长沙黄花机场', DYG: '张家界荷花机场',
  CTU: '成都双流机场', TFU: '成都天府机场', CKG: '重庆江北机场',
  MIG: '绵阳南郊机场', JZH: '九寨黄龙机场', DCY: '稻城亚丁机场', XIC: '西昌青山机场',
  KWE: '贵阳龙洞堡机场', ZYI: '遵义新舟机场',
  KMG: '昆明长水机场', LJG: '丽江三义机场', DLU: '大理凤仪机场', JHG: '西双版纳嘎洒机场', DIG: '迪庆香格里拉机场', TCZ: '腾冲驼峰机场',
  NNG: '南宁吴圩机场', KWL: '桂林两江机场', BHY: '北海福成机场', LZH: '柳州白莲机场',
  HAK: '海口美兰机场', SYX: '三亚凤凰机场',
  XIY: '西安咸阳机场', ENY: '延安南泥湾机场', HZG: '汉中城固机场',
  LHW: '兰州中川机场', DNH: '敦煌莫高机场', JGN: '嘉峪关机场',
  XNN: '西宁曹家堡机场', INC: '银川河东机场',
  URC: '乌鲁木齐地窝堡机场', KHG: '喀什徕宁机场', YIN: '伊宁机场', AAT: '阿勒泰雪都机场', KRL: '库尔勒梨城机场',
  LXA: '拉萨贡嘎机场', LZY: '林芝米林机场', RKZ: '日喀则和平机场',
  SJW: '石家庄正定机场', TYN: '太原武宿机场', DAT: '大同云冈机场',
  HET: '呼和浩特白塔机场', BAV: '包头东河机场', HLD: '呼伦贝尔海拉尔机场', DSN: '鄂尔多斯伊金霍洛机场',
  SHE: '沈阳桃仙机场', DLC: '大连周水子机场', CGQ: '长春龙嘉机场', YNJ: '延吉朝阳川机场', NBS: '长白山机场',
  HRB: '哈尔滨太平机场', OHE: '漠河古莲机场',
  HKG: '香港国际机场', MFM: '澳门国际机场', TPE: '台北桃园机场',
};

/** 中国常见机场简称关键词（用于无“机场”二字的航旅/携程截图，如“北京首都 T3”、“南京禄口 T2”） */
const AIRPORT_HUB_PATTERN = /(?:(?:北京|上海|广州|深圳|杭州|南京|成都|重庆|西安|武汉|长沙|郑州|青岛|济南|厦门|福州|昆明|海口|三亚|贵阳|南宁|桂林|沈阳|大连|哈尔滨|长春|太原|石家庄|合肥|南昌|兰州|西宁|银川|乌鲁木齐|拉萨|丽江|西双版纳|呼和浩特|宁波|温州|无锡|泉州|珠海|揭阳|天津|烟台|威海|徐州|常州|南通|扬州|泰州|淮安|盐城|连云港|宜昌|襄阳|恩施|张家界|大理|绵阳|遵义|香港|澳门|台北)?(?:首都|大兴|虹桥|浦东|白云|宝安|萧山|禄口|天府|双流|江北|咸阳|天河|黄花|新郑|胶东|流亭|遥墙|高崎|长乐|长水|美兰|凤凰|龙洞堡|吴圩|两江|桃仙|周水子|太平|龙嘉|武宿|正定|新桥|昌北|中川|曹家堡|河东|地窝堡|贡嘎|三义|嘎洒|白塔|栎社|龙湾|硕放|晋江|金湾|潮汕|滨海|涟水|三峡|蓬莱|观音|奔牛|兴东|南洋|花果山|赤鱲角)(?:国际)?(?:机场)?(?:\s*T[1-4])?)/g;

/** 只读取指定标签后的值，避免把整个订单截图文本带进票夹。 */
function labeled(lines: string[], label: RegExp): string {
  for (const line of lines) {
    const match = label.exec(line);
    if (!match) continue;
    const value = line.slice(match[0].length)
      .split(/\s{2,}|[|｜]|(?:到达站|出发站|座位号|检票口|到达机场|降落机场|登机口|座位)\s*:/)[0].trim();
    if (value) return value.slice(0, 80);
  }
  return '';
}

function matchRawDates(text: string): Array<{ year?: string; month: string; day: string }> {
  const out: Array<{ year?: string; month: string; day: string }> = [];
  for (const m of text.matchAll(DATE)) {
    const [full, year, , month, mdSep, day] = m;
    const after = text.slice((m.index ?? 0) + full.length);
    // 排除评分/距离/床宽/面积等小数（如 4.8分、1.8米大床、2.3公里、30.5㎡）
    if (!year && mdSep === '.' && DECIMAL_UNIT_SUFFIX.test(after)) continue;
    const mon = Number(month);
    const d = Number(day);
    if (mon < 1 || mon > 12 || d < 1 || d > 31) continue;
    out.push({ year, month, day });
  }
  return out;
}

function bookingDates(text: string, planContext: unknown): string[] {
  const context = planContext && typeof planContext === 'object' ? planContext as Record<string, unknown> : {};
  const tripStart = String(context.startDate ?? '');
  const tripEnd = String(context.endDate || tripStart);

  const resolveDate = (year: string | undefined, month: string, day: string): string => {
    const suffix = month.padStart(2, '0') + '-' + day.padStart(2, '0');
    const fullYear = year ? (year.length === 2 ? `20${year}` : year) : '';
    const candidates = [...new Set([tripStart.slice(0, 4), tripEnd.slice(0, 4)])]
      .filter(Boolean)
      .map((tripYear) => tripYear + '-' + suffix)
      .filter((date) => date >= tripStart && date <= tripEnd);
    const date = fullYear ? fullYear + '-' + suffix : candidates.length === 1 ? candidates[0] : '';
    const parsed = new Date(date + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
  };

  const results: string[] = [];
  for (const { year, month, day } of matchRawDates(text)) {
    const d = resolveDate(year, month, day);
    if (d) results.push(d);
  }
  for (const [, day, mon, year] of text.matchAll(ENG_DATE)) {
    const month = ENG_MONTHS[mon.toUpperCase()];
    if (!month) continue;
    const d = resolveDate(year, month, day);
    if (d) results.push(d);
  }
  return results;
}

function cleanTime(value: string): string {
  const matched = value.match(TIME)?.[0];
  if (!matched) return '';
  const [h, m] = matched.replace('：', ':').split(':');
  return `${h.padStart(2, '0')}:${m}`;
}

function place(value: string): string {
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

/**
 * 纠偏纸质火车票站名常见 OCR 形近错字，并结合票面拼音行（如 NANJINGNAN LIANSHUI）交叉校验。
 * 例：南京丙站 + NANJINGNAN → 南京南站；南京责站 → 南京南站。
 */
function fixStationOcrName(station: string, pinyinToken?: string): string {
  const py = (pinyinToken || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (py && PINYIN_STATION_MAP[py]) {
    return PINYIN_STATION_MAP[py];
  }
  let fixed = station;
  if (!fixed) return '';

  // 结合拼音后缀纠偏方位字（南/东/西/北）
  if (py.endsWith('NAN') && /[\u3400-\u9fff]{2,8}[^\u5357]站$/.test(fixed)) {
    fixed = fixed.replace(/[^\u5357]站$/, '南站');
  } else if (py.endsWith('DONG') && /[\u3400-\u9fff]{2,8}[车乐冻栋束]站$/.test(fixed)) {
    fixed = fixed.replace(/[车乐冻栋束]站$/, '东站');
  } else if (py.endsWith('XI') && /[\u3400-\u9fff]{2,8}[四酉晒]站$/.test(fixed)) {
    fixed = fixed.replace(/[四酉晒]站$/, '西站');
  } else if (py.endsWith('BEI') && /[\u3400-\u9fff]{2,8}[比此兆]站$/.test(fixed)) {
    fixed = fixed.replace(/[比此兆]站$/, '北站');
  }

  // 即使拼音行未完整识别，中国火车站几乎不存在“XX丙站 / XX责站 / XX甫站”，多为“南站”底纹误读
  fixed = fixed.replace(/^([\u3400-\u9fff]{2,6})[丙责甫两]站$/, '$1南站');
  return fixed;
}

/** 提取纸质车票中紧跟在站名行下方的全大写/首字母大写拼音对（如 NANJINGNAN LIANSHUI）。 */
function extractPinyinPair(lines: string[]): [string, string] | null {
  for (const line of lines) {
    if (/\d/.test(line)) continue;
    const tokens = line.trim().split(/\s+/).filter((t) => /^[A-Za-z]{3,20}$/.test(t));
    if (tokens.length === 2) {
      const a = tokens[0].toUpperCase();
      const b = tokens[1].toUpperCase();
      if (!/^(?:FROM|TO|GATE|SEAT|DATE|TIME|FLIGHT|BOARDING|PASS|CHINA|RAILWAY)$/.test(a)
        && !/^(?:FROM|TO|GATE|SEAT|DATE|TIME|FLIGHT|BOARDING|PASS|CHINA|RAILWAY)$/.test(b)) {
        return [a, b];
      }
    }
  }
  return null;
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

/** 提取航班号（优先匹配真实航司 IATA 代码，避免将登机口/票号/流水号误判为多个航班）。 */
function extractFlightCodes(text: string): string[] {
  const known: string[] = [];
  const generic: string[] = [];
  for (const match of text.matchAll(FLIGHT_CODE_GENERIC)) {
    const raw = match[0].replace(/\s/g, '').toUpperCase();
    const prefix = raw.slice(0, 2);
    // 排除常见非航班编号：票号前缀/证件/订单/日期/航站楼
    if (/^(?:ET|NO|ID|SQ|PN|SN|TK\d{4})/.test(raw) && !KNOWN_AIRLINE_CODES.has(prefix)) continue;
    if (/^(?:20|19)\d{2}$/.test(raw)) continue;
    if (KNOWN_AIRLINE_CODES.has(prefix)) {
      if (!known.includes(raw)) known.push(raw);
    } else if (!generic.includes(raw)) {
      generic.push(raw);
    }
  }
  return known.length > 0 ? known : generic;
}

/** 从机票截图或纸质登机牌提取起降机场（支持中文机场全称、简称+T1/T2/T3 及三字码）。 */
function extractFlightRoute(lines: string[], fullText: string): { from: string; to: string } {
  // 1. 显式标签
  const labeledFrom = place(labeled(lines, /^(?:起飞机场|出发机场|出发地|始发地|出发|FROM)\s*[:：]?\s*/i));
  const labeledTo = place(labeled(lines, /^(?:到达机场|降落机场|目的地|到达地|到达|TO)\s*[:：]?\s*/i));
  if (labeledFrom && labeledTo) return { from: labeledFrom, to: labeledTo };

  // 2. 箭头行
  const arrowLine = lines.map((line) => line.match(/([^→⟶➜]+)[→⟶➜]([^→⟶➜]+)/)).find(Boolean);
  if (arrowLine) {
    const f = place(arrowLine[1]);
    const t = place(arrowLine[2]);
    if (f && t) return { from: f, to: t };
  }

  // 3. 扫描带“机场”字样或常见机场枢纽简称（如“北京首都 T3”、“南京禄口 T2”、“浦东国际机场 T1”）
  const airports: string[] = [];
  const pushAirport = (name: string) => {
    const cleaned = name.replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length < 2) return;
    if (/^(?:起飞机场|到达机场|国际机场|机场|航站楼)$/.test(cleaned)) return;
    if (!airports.some((item) => item.includes(cleaned) || cleaned.includes(item))) {
      airports.push(cleaned);
    }
  };
  for (const line of lines) {
    for (const m of line.matchAll(/([\u3400-\u9fff]{2,10}(?:国际)?机场(?:\s*T[1-4])?)/g)) {
      pushAirport(m[1]);
    }
    for (const m of line.matchAll(AIRPORT_HUB_PATTERN)) {
      if (m[0].length >= 2) pushAirport(m[0]);
    }
  }
  if (airports.length >= 2) {
    return { from: labeledFrom || airports[0], to: labeledTo || airports[1] };
  }

  // 4. 扫描登机牌 / 电子行程单三字码（如 PEK / SHA / NKG / CAN）
  const iataAirports: string[] = [];
  for (const m of fullText.matchAll(/\b([A-Z]{3})\b/g)) {
    const mapped = IATA_AIRPORT_MAP[m[1]];
    if (mapped && !iataAirports.includes(mapped)) {
      iataAirports.push(mapped);
    }
    if (iataAirports.length >= 2) break;
  }
  if (iataAirports.length >= 2) {
    return { from: labeledFrom || iataAirports[0], to: labeledTo || iataAirports[1] };
  }

  return {
    from: labeledFrom || airports[0] || iataAirports[0] || '',
    to: labeledTo || airports[1] || iataAirports[1] || '',
  };
}

function extractFlightSeatGateInfo(ticketText: string, ticketLines: string[]): string {
  const cabin = ticketText.match(CABIN_CLASS_RE)?.[0] || '';
  const seatMatch = ticketText.match(/(?:座位号?|SEAT)\s*[:：]?\s*(\d{1,2}\s*[A-HJ-K])\b/i);
  const seat = seatMatch?.[1]?.replace(/\s+/g, '').toUpperCase() || labeled(ticketLines, /^(?:座位号|座位)\s*:\s*/);
  const gateMatch = ticketText.match(/(?:登机口|GATE)\s*[:：]?\s*([A-Z]?\d{1,3}[A-Z]?)\b/i);
  const gate = gateMatch?.[1] ? `登机口${gateMatch[1].toUpperCase()}` : '';
  const parts: string[] = [];
  if (cabin) parts.push(cabin);
  if (seat) parts.push(seat);
  if (gate) parts.push(gate);
  return parts.join(' · ');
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

function cleanHotelName(raw: string): string {
  let name = raw.trim();
  // 循环剥离可能被 OCR 合并到酒店名前的状态词或平台名（如“待入住全季酒店...”、“百度地图汉庭酒店...”）
  for (let i = 0; i < 3; i++) {
    const next = name.replace(HOTEL_PREFIX_NOISE, '').trim();
    if (next === name) break;
    name = next;
  }
  // 补齐被 OCR 截断的半边括号，并统一为半角括号
  name = name.replace(/（/g, '(').replace(/）/g, ')');
  if (name.includes('(') && !name.includes(')')) {
    name = name.replace(/\([^)]*$/, (seg) => (seg.length >= 3 ? `${seg})` : ''));
  }
  name = name.replace(/^[\s·\-|｜:：>]+|[\s·\-|｜:：>]+$/g, '').trim();
  if (!name || name.length < 3 || HOTEL_APP_NOISE.test(name)) return '';
  return name.slice(0, 60);
}

function extractHotelName(ticketLines: string[], coreLines: string[]): string {
  const fromLabel = cleanHotelName(labeled(ticketLines, /^(?:酒店名称|住宿名称|民宿名称|客栈名称|酒店)\s*[:：]\s*/));
  if (fromLabel) return fromLabel;
  for (const line of coreLines) {
    if (HOTEL_APP_NOISE.test(line.trim())) continue;
    const m = line.match(HOTEL_NAME_RE);
    if (m?.[1]) {
      const cleaned = cleanHotelName(m[1]);
      if (cleaned) return cleaned;
    }
  }
  for (const line of coreLines) {
    if (HOTEL_APP_NOISE.test(line.trim())) continue;
    const m = line.match(HOTEL_BRAND_RE);
    if (m?.[1]) {
      const cleaned = cleanHotelName(m[1]);
      if (cleaned && cleaned.length >= 4) return cleaned;
    }
  }
  return '';
}

function extractHotelCity(hotelName: string, coreLines: string[]): string {
  const explicitAddressLines = coreLines.filter((l) => /(?:地址|位置|位于)|(?:省|市|区|县).{0,12}(?:路|街|道|巷|号|广场|站)/.test(l));
  const otherLines = coreLines.filter((l) => !explicitAddressLines.includes(l) && !/客服|热线|下载|广告|推荐|优惠券/.test(l));
  const searchPool = [hotelName, ...explicitAddressLines, ...otherLines];
  for (const text of searchPool) {
    if (!text) continue;
    for (const placeName of SORTED_CHINA_PLACES) {
      if (text.includes(placeName)) return placeName;
    }
  }
  return '';
}

function extractHotelRoomInfo(ticketText: string, ticketLines: string[]): string {
  const fromLabel = labeled(ticketLines, /^(?:房型|房间类型|预订房型)\s*[:：]\s*/);
  const rawRoom = fromLabel || ticketText.match(ROOM_TYPE_RE)?.[1]?.trim() || '';
  const roomType = rawRoom
    .replace(/^(?:房型|房间类型|预订房型)[:：\s]*/, '')
    .replace(/^[\s·\-|｜:：,，]+|[\s·\-|｜:：,，]+$/g, '')
    .trim();
  const breakfast = ticketText.match(BREAKFAST_RE)?.[0] || '';
  const roomNightCombined = ticketText.match(/\d{1,2}\s*间\s*\d{1,2}\s*晚/)?.[0].replace(/\s+/g, '') || '';
  const nightsOnly = ticketText.match(/共\s*\d{1,2}\s*晚/)?.[0].replace(/\s+/g, '')
    || ticketText.match(/(?<!\d)\d{1,2}\s*晚/)?.[0].replace(/\s+/g, '')
    || '';
  const roomsOnly = ticketText.match(/(?<!\d)\d{1,2}\s*间(?![房早])/)?.[0].replace(/\s+/g, '') || '';
  const staySpan = roomNightCombined
    || (roomsOnly && nightsOnly ? `${roomsOnly}${nightsOnly.replace(/^共/, '')}` : nightsOnly || roomsOnly);
  const parts: string[] = [];
  if (roomType) parts.push(roomType);
  if (breakfast && !roomType.includes(breakfast)) parts.push(breakfast);
  if (staySpan && !roomType.includes(staySpan)) parts.push(staySpan);
  return parts.join(' · ');
}

function addIsoDays(isoDate: string, delta: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

const HOTEL_NON_STAY_DATE_LINE = /下单时间|付款时间|支付时间|预订时间|确认时间|提交时间|订单创建|出票时间|购票时间|值机截止|登机时间|免费取消|不可取消|取消政策|最晚取消|限时取消|扣款|有效期|过期|开票|发票/;

/**
 * 携程/美团/飞猪/华住/百度地图等主流酒店截图常只写“03月24日 入住 03月26日 离店”或“05-01 - 05-03 共2晚”而不带年份，
 * 且截图内常混有“免费取消截止日期”“评分 4.8分”“1.8米大床”等干扰；优先从入离行精准提取并补全年份与晚数。
 */
function extractHotelDates(coreLines: string[], planContext: unknown): { date: string; endDate: string } {
  const context = planContext && typeof planContext === 'object' ? planContext as Record<string, unknown> : {};
  const tripStartYear = /^\d{4}/.test(String(context.startDate ?? '')) ? Number(String(context.startDate).slice(0, 4)) : 0;
  const fallbackYear = tripStartYear || new Date().getFullYear();

  const staySafeLines = coreLines.filter((line) => !HOTEL_NON_STAY_DATE_LINE.test(line));
  const stayCueLines = staySafeLines.filter((line) =>
    /(?:入住|离店|退房|入离|共\s*\d{1,2}\s*晚|\d{1,2}\s*间\s*\d{1,2}\s*晚)/.test(line)
    || /(?:\d{1,2}[月\-./]\d{1,2}日?\s*(?:[（(][^）)]{1,6}[）)])?\s*[-~—–至到]\s*\d{1,2}[月\-./]\d{1,2}日?)/.test(line),
  );
  const stayCueText = stayCueLines.join('\n');
  const safeText = staySafeLines.join('\n');

  const toIso = (y: number, m: number, d: number) => {
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const parsed = new Date(`${iso}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : '';
  };

  const parsePairFromText = (source: string): { date: string; endDate: string } => {
    const raw = matchRawDates(source);
    if (!raw.length) return { date: '', endDate: '' };
    const firstYear = raw[0].year ? Number(raw[0].year) : fallbackYear;
    const firstDate = toIso(firstYear, Number(raw[0].month), Number(raw[0].day));
    if (!firstDate) return { date: '', endDate: '' };
    let secondDate = '';
    for (let i = 1; i < raw.length; i++) {
      const m = Number(raw[i].month);
      const d = Number(raw[i].day);
      let y = raw[i].year ? Number(raw[i].year) : firstYear;
      if (!raw[i].year && (m < Number(raw[0].month) || (m === Number(raw[0].month) && d < Number(raw[0].day)))) {
        y = firstYear + 1;
      }
      const cand = toIso(y, m, d);
      if (cand && cand > firstDate) {
        secondDate = cand;
        break;
      }
    }
    return { date: firstDate, endDate: secondDate };
  };

  // 1. 优先从明确的入离日期行提取（不受 tripEnd 截断，且避开取消政策/下单日期）
  let { date, endDate } = stayCueText ? parsePairFromText(stayCueText) : { date: '', endDate: '' };

  // 2. 若入离行未命中或不全，再结合行程上下文与安全文本补齐
  if (!date) {
    const strict = [...new Set(bookingDates(safeText, planContext))];
    date = strict[0] || '';
    endDate = strict.length >= 2 ? strict[1] : '';
  }
  if (!date && /(?:入住|离店|退房|共\s*\d{1,2}\s*晚|\d{1,2}\s*间\s*\d{1,2}\s*晚)/.test(safeText)) {
    ({ date, endDate } = parsePairFromText(safeText));
  }

  // 3. 若已有入住日但缺离店日，按“共 N 晚 / 1间N晚 / 住N晚”自动推算离店日
  if (date && !endDate) {
    const nightsMatch = safeText.match(/(?:共\s*|\d{1,2}\s*间\s*|住\s*)(\d{1,2})\s*晚/);
    const nights = nightsMatch ? Number(nightsMatch[1]) : 0;
    if (nights >= 1 && nights <= 30) {
      endDate = addIsoDays(date, nights);
    }
  }

  return { date, endDate };
}

function extractHotelTimes(ticketLines: string[], safeText: string): { startTime: string; endTime: string } {
  const labeledStart = labeled(ticketLines, /^(?:入住时间|到店时间|办理入住)\s*[:：]\s*/);
  const labeledEnd = labeled(ticketLines, /^(?:退房时间|离店时间|办理退房)\s*[:：]\s*/);
  const inlineStart = safeText.match(/([01]?\d|2[0-3])[:：]([0-5]\d)\s*(?:以?后|起)?\s*(?:办理)?入住/)
    ?? safeText.match(/(?:入住时间|到店时间|办理入住)\s*[:：]?\s*([01]?\d|2[0-3])[:：]([0-5]\d)/);
  const inlineEnd = safeText.match(/([01]?\d|2[0-3])[:：]([0-5]\d)\s*(?:之?前|前)?\s*(?:办理)?(?:退房|离店)/)
    ?? safeText.match(/(?:退房时间|离店时间|办理退房)\s*[:：]?\s*([01]?\d|2[0-3])[:：]([0-5]\d)/);
  return {
    startTime: cleanTime(labeledStart || (inlineStart ? `${inlineStart[1]}:${inlineStart[2]}` : '')),
    endTime: cleanTime(labeledEnd || (inlineEnd ? `${inlineEnd[1]}:${inlineEnd[2]}` : '')),
  };
}

/** 从设备内 OCR 结果提取可核对的票面字段。未知的日期、金额和地点保持空白。 */
export function bookingFromOcr(text: string, planContext: unknown): BookingRecord {
  const lines = text.normalize('NFKC').split(/\r?\n/).map((line) => line
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/(\d)\s+(?=[年月日号开元车厢座铺检晚间])/g, '$1')
    .replace(/([年月日￥¥])\s+(?=\d)/g, '$1')
    .replace(/(\d)\s*[:：]\s*(?=\d)/g, '$1:')
    .trim()).filter(Boolean);

  // 过滤可能包含乘客姓名、证件号码或误判为车次的订单编号的行。
  const ticketLines = lines.filter((line) => !/^(?:订单编号|订单号码|订单号|确认号|入住人|证件号|身份证|手机号|联系电话|旅客|乘客|乘车人|姓名|票号|电子客票号)\s*:/.test(line));
  const ticketText = ticketLines.join('\n');
  const coreLines = ticketLines.filter((line) => !BOILERPLATE_LINE.test(line));
  const coreText = coreLines.join('\n');

  const isPaperTicket = PAPER_TICKET_CUE.test(ticketText);
  const knownFlightCodes = extractFlightCodes(coreText).filter((c) => KNOWN_AIRLINE_CODES.has(c.slice(0, 2)));
  const strongHotel = !isPaperTicket && STRONG_HOTEL_CUE.test(ticketText);
  const explicitTrainCue = isPaperTicket || /火车票|车次|铁路|检票口|二等座|一等座|硬卧|软卧|报销凭证/.test(ticketText);
  // 若文本明确是酒店订单且不含真实航班号，避免“XX国际机场店 / 距天府机场2km”误判为机票
  const flight = (knownFlightCodes.length > 0 && !explicitTrainCue)
    || (!strongHotel && !isPaperTicket && FLIGHT_CUE.test(ticketText));
  // 若文本明确是酒店订单，避免“XX高铁站店 / 距南京南站高铁站500米”误判为火车票
  const isHotelCue = !flight && !explicitTrainCue && (strongHotel || (HOTEL_CUE.test(ticketText) && !/高铁|动车/.test(ticketText)));

  let code = '';
  const routeLineMatch = !flight && !isHotelCue ? extractTrainRouteFromLines(coreLines, '') : null;

  if (flight) {
    const flightCodes = extractFlightCodes(coreText);
    // 航司代码共享（如 MU5801 / FM9101）或单张登机牌优先取首个已知航司代码；不再误报多个航班
    code = flightCodes[0] || '';
  } else if (!isHotelCue) {
    const codeSet = new Set(Array.from(coreText.matchAll(TRAIN_CODE), (match) => match[0].replace(/\s/g, '').toUpperCase()));
    if (codeSet.size > 1 && !(isPaperTicket && routeLineMatch?.code)) {
      throw new Error('截图里有多个车次或航班，请裁切到一张票据再识别');
    }
    code = (isPaperTicket && routeLineMatch?.code) || [...codeSet][0] || routeLineMatch?.code || '';
  }

  let kind: BookingKind = 'other';
  if (flight) kind = 'flight';
  else if (isHotelCue) kind = 'hotel';
  else if (code || isPaperTicket || /火车票|车次|铁路|检票口|高铁|动车/.test(ticketText)) kind = 'train';
  else if (/酒店|民宿|入住|退房/.test(ticketText)) kind = 'hotel';
  else if (/门票|景区|入场券|演出/.test(ticketText)) kind = 'ticket';

  const hotelName = kind === 'hotel' ? extractHotelName(ticketLines, coreLines) : '';
  const ticketName = kind === 'ticket' ? labeled(ticketLines, /^(?:景点(?:名称)?|景区(?:名称)?|门票名称|演出名称|项目名称)\s*:\s*/) : '';
  const hotelCity = kind === 'hotel' ? extractHotelCity(hotelName, coreLines) : '';

  let fromLocation = '';
  let toLocation = '';

  if (kind === 'flight') {
    const flightRoute = extractFlightRoute(coreLines, coreText);
    fromLocation = flightRoute.from;
    toLocation = flightRoute.to;
  } else if (kind !== 'hotel') {
    const route = coreLines.map((line) => line.match(/([^→⟶➜]+)[→⟶➜]([^→⟶➜]+)/)).find(Boolean);
    const trainRoute = kind === 'train'
      ? (routeLineMatch || extractTrainRouteFromLines(coreLines, code))
      : null;
    const stationPair = kind === 'train' && !trainRoute && !route
      ? extractStationPairFallback(coreLines)
      : null;
    const pinyinPair = kind === 'train' ? extractPinyinPair(coreLines) : null;

    const rawFrom = place(
      labeled(ticketLines, /^(?:出发站|始发站|上车站|起飞机场|出发地|出发)\s*:\s*/)
      || route?.[1]
      || trainRoute?.from
      || stationPair?.from
      || '',
    );
    const rawTo = place(
      labeled(ticketLines, /^(?:到达站|终到站|下车站|到达机场|目的地|到达)\s*:\s*/)
      || route?.[2]
      || trainRoute?.to
      || stationPair?.to
      || '',
    );

    fromLocation = kind === 'train' ? fixStationOcrName(rawFrom, pinyinPair?.[0]) : rawFrom;
    toLocation = kind === 'train' ? fixStationOcrName(rawTo, pinyinPair?.[1]) : rawTo;
  }

  if (!code && !hotelName && !ticketName && (!(fromLocation && toLocation) || kind === 'other')) {
    throw new Error('截图中未识别到清晰的车票、航班、酒店或门票信息，请裁切票面或手动填写');
  }

  // 下单和付款时间不能当成出发时间。纸质车票仅有发车时刻（如 11:56开），也应准确提取。
  const scheduleText = coreLines.filter((line) => !/下单时间|付款时间|支付时间|订单创建|出票时间|购票时间|值机截止|登机时间/.test(line)).join('\n');
  const hotelSafeText = coreLines.filter((line) => !HOTEL_NON_STAY_DATE_LINE.test(line)).join('\n');
  const hotelDates = kind === 'hotel' ? extractHotelDates(coreLines, planContext) : null;
  const hotelTimes = kind === 'hotel' ? extractHotelTimes(ticketLines, hotelSafeText) : null;
  const dates = [...new Set(bookingDates(scheduleText, planContext))];
  const times = scheduleText.match(TIME) ?? [];
  const departWithKai = scheduleText.match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*开/);
  const startTime = kind === 'hotel'
    ? (hotelTimes?.startTime || '')
    : cleanTime(
      labeled(ticketLines, /^(?:出发时间|发车时间|起飞时间|入住时间|发车|起飞|计划起飞)\s*:\s*/)
      || (departWithKai ? `${departWithKai[1]}:${departWithKai[2]}` : '')
      || (times.length >= 2 ? (times[0] || '') : (times.length === 1 && (kind === 'train' || kind === 'flight' || isPaperTicket) ? (times[0] || '') : '')),
    );
  const endTime = kind === 'hotel'
    ? (hotelTimes?.endTime || '')
    : cleanTime(
      labeled(ticketLines, /^(?:到达时间|抵达时间|落地时间|退房时间|抵达|落地|计划到达)\s*:\s*/)
      || (times.length >= 2 && !departWithKai ? (times[1] || '') : ''),
    );

  const priceLines = coreLines
    .filter((line) => !/优惠|立减|满减|抵扣|红包|返现|押金|手续费|退票费|机建|燃油|原价|门市价|立省|已省|减免/.test(line))
    .join('\n');
  const amountMatch = ticketText.match(/(?:票价|实付(?:金额|款)?|实际支付|在线支付|在线付|到店付|已支付|已付|支付金额|订单金额|订单总额|房费(?:总计|合计)?|总价|总计|共支付|应付|需支付|合计)\s*[:：]?\s*[¥￥Y羊]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/)
    ?? priceLines.match(/[¥￥]\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/)
    ?? priceLines.match(/(?<!\d)(\d{1,5}(?:\.\d{1,2})?)\s*元/);
  const amount = amountMatch ? Number(amountMatch[1].replaceAll(',', '')) : NaN;

  const seatOrRoom = kind === 'hotel'
    ? extractHotelRoomInfo(ticketText, ticketLines)
    : kind === 'flight'
      ? extractFlightSeatGateInfo(ticketText, ticketLines)
      : extractTrainSeatGateInfo(ticketText, ticketLines, kind === 'train' && isPaperTicket);

  const resolvedDate = kind === 'hotel' ? (hotelDates?.date || '') : (dates.length <= 2 ? dates[0] || '' : '');
  const resolvedEndDate = kind === 'hotel' ? (hotelDates?.endDate || '') : (dates.length === 2 ? dates[1] : '');

  return {
    id: createLocalId(), kind, code, fromLocation, toLocation, hotelName,
    title: hotelName || ticketName || [code, [fromLocation, toLocation].filter(Boolean).join(' → ')].filter(Boolean).join(' '),
    date: resolvedDate, endDate: resolvedEndDate, startTime, endTime, city: hotelCity,
    amountYuan: Number.isFinite(amount) ? amount : null,
    seatOrRoom, note: '', createdAt: new Date().toISOString(),
  };
}
