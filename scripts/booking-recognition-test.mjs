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
assert.equal(redPaper.fromLocation, '北京西');
assert.equal(redPaper.toLocation, '西安');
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

console.log('On-device booking extraction: order types, paper tickets, dates, prices, and ambiguous screenshots OK');
