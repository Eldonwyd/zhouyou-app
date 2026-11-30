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
console.log('On-device booking extraction: order types, dates, prices, and ambiguous screenshots OK');
