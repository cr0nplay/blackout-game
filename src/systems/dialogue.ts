export const RESIDENT_LINES = [
  'ТА БЛЯТЬ, Я ТОЛЬКО КОМП ВКЛЮЧИЛ!',
  'ТА БЛЯТЬ, ТОЛЬКО ДАЛИ СВЕТ!',
  'ПЯТЬ МИНУТ, СУКА! ПЯТЬ МИНУТ БЫЛ СВЕТ!',
  'Я ДАЖЕ ЧАЙНИК ДОКИПЯТИТЬ НЕ УСПЕЛ, БЛЯТЬ!',
  'НУ ЁБ ВАШУ МАТЬ, У МЕНЯ КАТКА!',
  'Я Ж СОХРАНИТЬСЯ НЕ УСПЕЛ! СУКА-А-А!',
  'ТА Я ДАЖЕ ОБРАДОВАТЬСЯ НЕ УСПЕЛ!',
  'КАКИЕ ЭКСТРЕННЫЕ?! У МЕНЯ ЕЩЁ ПЛАНОВЫЕ НЕ ЗАКОНЧИЛИСЬ!',
  'ДА ВЫ ИЗДЕВАЕТЕСЬ, БЛЯТЬ?! РОУТЕР ДАЖЕ ЗАГРУЗИТЬСЯ НЕ УСПЕЛ!',
  'ДЕВЯНОСТО ДЕВЯТЬ ПРОЦЕНТОВ БЫЛО, СУКА!',
  'ГАЛЯ, НЕ УБИРАЙ СВЕЧКИ! ОПЯТЬ ЭТА ХУЙНЯ!',
  'ТА Я В ЛИФТЕ, БЛЯТЬ! В ЛИФТЕ!',
  'АЛЛО! У ВАС ТАМ РУБИЛЬНИК НА КАЧЕЛЯХ?!',
  'Я ТУ СВЕЧКУ УЖЕ ЗАДУВАТЬ ЗАЕБАЛСЯ!',
  'КТО СКАЗАЛ “НАКОНЕЦ-ТО ДАЛИ”?! НУ КТО НАХУЙ СКАЗАЛ?!',
  'СВЕТ ВЕРНИТЕ! Я УЖЕ ЗАБЫЛ, ЗАЧЕМ ВСТАЛ!',
] as const;

export const DISPATCHER_LINES = [
  'Відсутність світла стабілізовано',
  'Графік був актуальний, коли ми його малювали',
  'Попередження надішлемо після відключення',
  'Стабілізаційні завершено. Починаємо екстрені',
  'Ваше звернення дуже важливе. Залишайтесь у темряві',
  'За документами вже полагодили',
  'Користуйтеся швидше',
] as const;

export const RESTORATION_LINE = 'Є СВІТЛО! ШВИДКО ЧАЙНИК!';

export class DialoguePool {
  private residentIndex = -1;
  private dispatcherIndex = -1;
  constructor(private random: () => number = Math.random) {}
  nextResident(blackout = false): string {
    const size = blackout ? 2 : RESIDENT_LINES.length;
    let index = Math.floor(this.random() * size);
    if (index === this.residentIndex) index = (index + 1) % size;
    this.residentIndex = index;
    return RESIDENT_LINES[index]!;
  }
  nextDispatcher(): string {
    let index = Math.floor(this.random() * DISPATCHER_LINES.length);
    if (index === this.dispatcherIndex) index = (index + 1) % DISPATCHER_LINES.length;
    this.dispatcherIndex = index;
    return DISPATCHER_LINES[index]!;
  }
}
