import { WHEEL_SECTORS } from './infortuneWheel.js';

const amounts = [10, 50, 100, 150, 200, 30, 250, 100, 75, 20, 50, 200,
  10, 300, 100, 50, 150, 20, 500, 30, 100, 250, 50, 200];
export const DAILY_WHEEL_SECTORS = Object.freeze(amounts.map((amount, index) => Object.freeze({
  id: `daily-${index}`, kind: 'amount', amount, label: `${amount} gobblars`, unit: 'G',
  color: amount === 500 ? '#ffd255' : index === 6 ? '#73bdf4' : index === 12 ? '#8ad7b5' : WHEEL_SECTORS[index].color,
  golden: amount === 500,
})));
const paris = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
});
export function dailyWheelDate(now = Date.now()) {
  const parts = Object.fromEntries(paris.formatToParts(new Date(now)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const parisHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' });
export function nextDailyWheelReset(now = Date.now()) {
  const [year, month, day] = dailyWheelDate(now).split('-').map(Number);
  const midnightUtc = Date.UTC(year, month - 1, day + 1);
  return midnightUtc - Number(parisHour.format(new Date(midnightUtc))) * 3600000;
}
