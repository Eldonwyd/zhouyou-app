import assert from 'node:assert/strict';
import { bookingFromOcr } from '../src/booking-recognition.ts';

// 票面中的付款时间和个人信息不能覆盖行程字段，也不能进入草稿备注。
const train = bookingFromOcr(`铁路电子车票
订单号：D9876
旅客：测试旅客
G 128
北 京 南 站 → 上 海 虹 桥 站
2026年12月18日
发车时间：9 : 25
到达时间：14:50
付款时间：2026-11-30 15:03
票价：￥553.50
05车 12A`, null);
assert.equal(train.kind, 'train');
assert.equal(train.code, 'G128');
assert.equal(train.fromLocation, '北京南站');
assert.equal(train.toLocation, '上海虹桥站');
assert.equal(train.date, '2026-12-18');
assert.equal(train.startTime, '09:25');
assert.equal(train.endTime, '14:50');
assert.equal(train.amountYuan, 553.5);
assert.equal(train.seatOrRoom, '05车 12A');
assert.doesNotMatch(JSON.stringify(train), /D9876|测试旅客/);

const flight = bookingFromOcr(`登机牌 MU5801
起飞机场：昆明长水机场
到达机场：北京大兴机场
12月18日
起飞时间：23:20
落地时间：01:10
实付：0元`, { startDate: '2026-12-17', endDate: '2026-12-19' });
assert.equal(flight.kind, 'flight');
assert.equal(flight.code, 'MU5801');
assert.equal(flight.date, '2026-12-18');
assert.equal(flight.endDate, '');
assert.equal(flight.endTime, '01:10');
assert.equal(flight.amountYuan, 0);

assert.equal(bookingFromOcr('C2015\n12月18日', undefined).date, '');
assert.equal(bookingFromOcr('C2015\n2026-02-31', undefined).date, '');
assert.equal(bookingFromOcr('门票\n景点名称：故宫博物院', undefined).title, '故宫博物院');
assert.equal(bookingFromOcr('酒店名称：丽江测试酒店\n入住：2026-12-18\n退房：2026-12-19', undefined).endDate, '2026-12-19');
assert.throws(() => bookingFromOcr('铁路电子车票\nC2015\nG128', null), /多个车次/);
assert.throws(() => bookingFromOcr('普通聊天截图\n订单号：D5566', null), /未识别到/);

// 蓝色磁介质纸质火车票 / 报销凭证（含底纹干扰、中文字间空格与单发车时刻“开”）
const bluePaper = bookingFromOcr(`2 检票 口

宜昌 东 站 “ D958 ”南京 南 站
YICHANGDONG NANJINGNAN
2026 年 03 月 24 日 11:56 开 1%#8As
¥330.0% 二 等 座

仅 用 于 纪念 使 用
| 退票 改 签 时 须 交 回 车 站 | [=]: []`, null);
assert.equal(bluePaper.kind, 'train');
assert.equal(bluePaper.code, 'D958');
assert.equal(bluePaper.fromLocation, '宜昌东站');
assert.equal(bluePaper.toLocation, '南京南站');
assert.equal(bluePaper.date, '2026-03-24');
assert.equal(bluePaper.startTime, '11:56');
assert.equal(bluePaper.amountYuan, 330);
assert.equal(bluePaper.seatOrRoom, '1车8A号 · 二等座 · 2检票口');

// 红色纸质普速火车票（含检票口、铺位、无“站”字站名与新空调硬卧）
const redPaper = bookingFromOcr(`W012345 检票：3
北京西 K471 西安
Beijingxi Xian
2026 年 05 月 01 日 18:25 开 08 车 015 号 上铺
￥263.5 元 新空调硬卧
限乘当日当次车`, null);
assert.equal(redPaper.kind, 'train');
assert.equal(redPaper.code, 'K471');
assert.equal(redPaper.fromLocation, '北京西站');
assert.equal(redPaper.toLocation, '西安站');
assert.equal(redPaper.date, '2026-05-01');
assert.equal(redPaper.startTime, '18:25');
assert.equal(redPaper.amountYuan, 263.5);
assert.equal(redPaper.seatOrRoom, '08车 015号上铺 · 硬卧 · 检票口3');

// 纸质车票被 OCR 拆行且缺少箭头时，仍可按顶部站名对提取起终点
const splitPaper = bookingFromOcr(`5B检票口
杭州东站
G7302
上海虹桥站
2026年06月10日 08:15开
12车04F号 一等座
￥117.0元`, null);
assert.equal(splitPaper.kind, 'train');
assert.equal(splitPaper.code, 'G7302');
assert.equal(splitPaper.fromLocation, '杭州东站');
assert.equal(splitPaper.toLocation, '上海虹桥站');
assert.equal(splitPaper.date, '2026-06-10');
assert.equal(splitPaper.startTime, '08:15');
assert.equal(splitPaper.amountYuan, 117);
assert.equal(splitPaper.seatOrRoom, '12车04F号 · 一等座 · 5B检票口');

// 纸质车票“南京南站”被底纹误读成“南京丙站”时，结合拼音行与方位纠偏自动还原为“南京南站”
const typoPaper = bookingFromOcr(`南京 丙 站 G3325 涟水 站
NANJINGNAN LIANSHUI
2026 年 03 月 24 日 17:23 开
￥151.0 元 二 等 座`, null);
assert.equal(typoPaper.kind, 'train');
assert.equal(typoPaper.code, 'G3325');
assert.equal(typoPaper.fromLocation, '南京南站');
assert.equal(typoPaper.toLocation, '涟水站');
assert.equal(typoPaper.date, '2026-03-24');
assert.equal(typoPaper.startTime, '17:23');
assert.equal(typoPaper.amountYuan, 151);

// 携程/航旅风格中文机票截图（无“起飞机场：”标签、含航司简称与航站楼）
const ctripFlight = bookingFromOcr(`东航 MU5801 经济舱
2026年05月02日
08:15 南京禄口 T2
10:35 广州白云 T2
实付金额 ￥680`, null);
assert.equal(ctripFlight.kind, 'flight');
assert.equal(ctripFlight.code, 'MU5801');
assert.equal(ctripFlight.fromLocation, '南京禄口 T2');
assert.equal(ctripFlight.toLocation, '广州白云 T2');
assert.equal(ctripFlight.date, '2026-05-02');
assert.equal(ctripFlight.startTime, '08:15');
assert.equal(ctripFlight.endTime, '10:35');
assert.equal(ctripFlight.amountYuan, 680);
assert.equal(ctripFlight.seatOrRoom, '经济舱');

// 纸质登机牌（中英混合 + IATA三字码 + 英文月日 + 登机口与座位 + 干扰编号不误报多航班）
const boardingPass = bookingFromOcr(`BOARDING PASS 登机牌
FLIGHT CA1501 ET0987
PEK  SHA
DATE 24MAR26  09:40
GATE C12  SEAT 18A
经济舱`, null);
assert.equal(boardingPass.kind, 'flight');
assert.equal(boardingPass.code, 'CA1501');
assert.equal(boardingPass.fromLocation, '北京首都机场');
assert.equal(boardingPass.toLocation, '上海虹桥机场');
assert.equal(boardingPass.date, '2026-03-24');
assert.equal(boardingPass.startTime, '09:40');
assert.equal(boardingPass.seatOrRoom, '经济舱 · 18A · 登机口C12');

// 携程酒店订单截图（含分店括号、无年份入住/离店日期、房型与含双早）
const ctripHotel = bookingFromOcr(`携程酒店 订单已确认
全季酒店(南京新街口店)
03月24日 入住  03月26日 离店  共2晚
高级大床房 含双早 1间2晚
在线付 ￥798`, null);
assert.equal(ctripHotel.kind, 'hotel');
assert.equal(ctripHotel.hotelName, '全季酒店(南京新街口店)');
assert.equal(ctripHotel.city, '南京');
assert.match(ctripHotel.date, /^\d{4}-03-24$/);
assert.match(ctripHotel.endDate, /^\d{4}-03-26$/);
assert.equal(ctripHotel.amountYuan, 798);
assert.equal(ctripHotel.seatOrRoom, '高级大床房 · 含双早 · 1间2晚');

// 美团民宿 / 亚朵酒店订单截图（完整年份、实付款与房型）
const meituanHotel = bookingFromOcr(`美团酒店
亚朵酒店（宜昌万达广场店）
2026年05月01日 入住  共3晚
几木双床房 不含早
实付款 ¥1120.5`, null);
assert.equal(meituanHotel.kind, 'hotel');
assert.equal(meituanHotel.hotelName, '亚朵酒店(宜昌万达广场店)');
assert.equal(meituanHotel.city, '宜昌');
assert.equal(meituanHotel.date, '2026-05-01');
assert.equal(meituanHotel.endDate, '2026-05-04');
assert.equal(meituanHotel.amountYuan, 1120.5);
assert.equal(meituanHotel.seatOrRoom, '几木双床房 · 不含早 · 共3晚');

// 百度地图酒店订单截图（含顶部时钟、4.8分评分、距高铁站距离、1.8米床宽、免费取消截止日期、优惠干扰与实付 OCR 误读）
const baiduMapHotel = bookingFromOcr(`18:48
百度地图 订单详情
待入住 全季酒店(南京南站高铁站店)
4.8分  距南京南站高铁站500米
地址：江苏省南京市雨花台区玉兰路88号
11月30日 18:00前可免费取消
12月01日(周二) 入住  12月04日(周五) 离店  共3晚
高级大床房  1.8米大床  含双早  1间
14:00后入住  12:00前退房
已优惠 ￥30
实际支付 Y896.00`, { startDate: '2026-12-01', endDate: '2026-12-03' });
assert.equal(baiduMapHotel.kind, 'hotel');
assert.equal(baiduMapHotel.hotelName, '全季酒店(南京南站高铁站店)');
assert.equal(baiduMapHotel.city, '南京');
assert.equal(baiduMapHotel.date, '2026-12-01');
assert.equal(baiduMapHotel.endDate, '2026-12-04');
assert.equal(baiduMapHotel.startTime, '14:00');
assert.equal(baiduMapHotel.endTime, '12:00');
assert.equal(baiduMapHotel.amountYuan, 896);
assert.equal(baiduMapHotel.seatOrRoom, '高级大床房 · 含双早 · 1间3晚');

// 机场周边酒店不应被“国际机场”关键词误判为机票
const airportHotel = bookingFromOcr(`百度地图酒店
汉庭酒店(上海浦东国际机场店)
05-01 - 05-02  1间1晚
舒适双床房  不含早
已支付 ￥328`, { startDate: '2026-05-01', endDate: '2026-05-03' });
assert.equal(airportHotel.kind, 'hotel');
assert.equal(airportHotel.hotelName, '汉庭酒店(上海浦东国际机场店)');
assert.equal(airportHotel.city, '上海');
assert.equal(airportHotel.date, '2026-05-01');
assert.equal(airportHotel.endDate, '2026-05-02');
assert.equal(airportHotel.amountYuan, 328);
assert.equal(airportHotel.seatOrRoom, '舒适双床房 · 不含早 · 1间1晚');

console.log('On-device booking extraction: order types, paper tickets, flights, hotels, Baidu Maps, dates, prices, and ambiguous screenshots OK');
