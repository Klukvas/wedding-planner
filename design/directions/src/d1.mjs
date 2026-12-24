// Direction 1 «Друкарня»: ivory stationery, graphite ink, one moss accent, quiet hairlines.
import { icon } from './lib/icons.mjs';
import { oliveBranch, umbel } from './lib/botanical.mjs';
import { planSVG } from './lib/plan.mjs';
import { wedding as w, events, households } from './lib/data.mjs';

const wordmark = (cls = '') => `<span class="wordmark ${cls}">${w.brand}</span>`;
const mono = '<span class="monogram" aria-hidden="true">С<i>і</i>Д</span>';

/* ---------- Invitation A: centred letterpress card with an olive branch ---------- */

const programme = () => `<ol class="programme">${events
  .map((e) => `<li><span class="t num">${e.time}</span><span class="n">${e.name}</span><span class="p">${e.place}</span></li>`)
  .join('')}</ol>`;

export const cardA = () => `
<article class="card-a paper">
  <div class="frame">
    ${oliveBranch({ w: 520, h: 150, seed: 7, curveIn: [[26, 112], [150, 40], [326, 128], [462, 56]], leaves: 17, fruits: 5, cls: 'branch' })}
    <p class="intro">Разом із родинами<br>запрошуємо вас на наше весілля</p>
    <h1 class="names" data-fit><span>Соломія</span><em>та</em><span>Данило</span></h1>
    <div class="date num"><span>Субота</span><b>12 · 06 · 2027</b><span>Львів</span></div>
    <p class="venue">${w.venue}<br>Церемонія о 15:00</p>
    ${oliveBranch({ w: 220, h: 70, seed: 3, curveIn: [[22, 44], [70, 22], [130, 52], [186, 30]], leaves: 8, fruits: 2, scale: 1.1, cls: 'sprig' })}
  </div>
</article>`;

const invA = () => ({
  title: 'Запрошення «Оливка»',
  cls: 'inv-a',
  body: `
<main class="inv-a-page">
  <div class="stage">${cardA()}</div>
  <section class="details">
    <p class="dear">Дорогі Олено, Ігоре, Марку і Злато</p>
    <p class="lead">Ми дуже хочемо, щоб у цей день ви були поруч. Ось як він пройде.</p>
    ${programme()}
    <div class="cta">
      <a class="btn btn-ink" href="#">Відповісти за родину</a>
      <p>Чекаємо на відповідь до ${w.deadline}</p>
    </div>
    <nav class="more"><a href="#">${icon('map-pin', 16)}Як дістатися</a><a href="#">${icon('gift', 16)}Подарунок</a><a href="#">${icon('calendar', 16)}У календар</a></nav>
  </section>
</main>`,
});

/* ---------- Invitation B: night card, asymmetric, umbel bleeding off the edge ---------- */

export const cardB = () => `
<article class="card-b">
  <div class="art">${umbel({ w: 420, h: 600, seed: 11, cls: 'umbel', stroke: 0.9 })}</div>
  <p class="over">Запрошення на весілля</p>
  <h1 class="names" data-fit><span>Соломія</span><span><i>і</i> Данило</span></h1>
  <div class="foot">
    <div class="big num">12<span>06</span></div>
    <p>Субота, 2027 рік<br>${w.venue}<br>Львів, о 15:00</p>
  </div>
</article>`;

const invB = () => ({
  title: 'Запрошення «Вечірній кмин»',
  cls: 'inv-b',
  body: `
<main class="inv-b-page">
  ${cardB()}
  <section class="details">
    <p class="dear">Дорогі Олено та Ігоре</p>
    <p class="lead">Запрошуємо вас розділити з нами вечір, який ми чекали найбільше.</p>
    ${programme()}
    <div class="cta">
      <a class="btn btn-cream" href="#">Відповісти за родину</a>
      <p>Чекаємо на відповідь до ${w.deadline}</p>
    </div>
  </section>
</main>`,
});

/* ---------- RSVP ---------- */

const who = [['Олена', 'y'], ['Ігор', 'y'], ['Марко', 'y', '4–12 років'], ['Злата', '', '0–3 роки']];
const seg = (name, state) => `<div class="seg" role="radiogroup" aria-label="${name}"><label class="choice ${state === 'y' ? 'on' : ''}">${state === 'y' ? icon('check', 16) : ''}Буде</label><label class="choice ${state === 'n' ? 'on' : ''}">Не буде</label></div>`;
const select = (label, value, empty = false) => `<label class="field"><span>${label}</span><button class="select ${empty ? 'empty' : ''}" type="button">${value}${icon('chevron-down', 16)}</button></label>`;

const rsvp = () => ({
  title: 'Відповідь на запрошення',
  cls: 'rsvp',
  body: `
<main class="form-page">
  <header class="form-head">
    <div class="lang"><a class="on" href="#">Укр</a><a href="#">Pl</a><a href="#">En</a></div>
    <p class="mini-names">Соломія <em>та</em> Данило</p>
    <p class="mini-date num">12 червня 2027</p>
    <h1>Ваша відповідь</h1>
    <p class="hint">Родина Ковальчуків. Змінити відповідь можна до\u00a0${w.deadline.replace(' ', '\u00a0')}.</p>
  </header>

  <section class="ev">
    <div class="ev-head"><h2>Церемонія</h2><p class="num">15:00, капличка в саду</p></div>
    ${who.map(([n, s, a]) => `<div class="person"><div><b>${n}</b>${a ? `<small>${a}</small>` : ''}</div>${seg(n, s)}</div>`).join('')}
  </section>

  <section class="ev">
    <div class="ev-head"><h2>Вечеря</h2><p class="num">17:00, велика зала</p></div>
    <button class="btn btn-quiet same" type="button">${icon('copy', 16)}Так само, як на церемонії</button>
    ${who.map(([n, s, a], i) => `<div class="person col"><div class="row"><div><b>${n}</b>${a ? `<small>${a}</small>` : ''}</div>${seg(n, s)}</div>${s === 'y' ? select('Страва', ['Судак із зеленим маслом', 'Качка з яблуками', 'Дитяче меню'][i]) : ''}</div>`).join('')}
  </section>

  <section class="extra">
    <h2>Ще трохи</h2>
    <label class="choice check"><span class="box on">${icon('check', 14)}</span><span>Потрібен трансфер зі Львова<small>Автобус о 13:30 від Оперного театру</small></span></label>
    <label class="choice check"><span class="box"></span><span>Потрібне місце на ніч</span></label>
    <label class="field"><span>Алергії та особливості харчування</span><textarea rows="2" placeholder="Наприклад: у Марка алергія на горіхи"></textarea></label>
    <label class="choice check consent"><span class="box"></span><span>Я відповідаю за вказаних людей, і вони згодні, щоб ці відомості побачили пара та кухня<small>Без цієї позначки поле не збережеться</small></span></label>
    <label class="field"><span>Кілька слів для пари</span><textarea rows="3">Приїдемо трохи раніше, щоб обійняти вас до церемонії</textarea></label>
  </section>

  <footer class="submit"><button class="btn btn-ink" type="button">Надіслати відповідь</button></footer>
</main>`,
});

/* ---------- Couple cabinet shell ---------- */

const NAV = [['home', 'Головна'], ['users', 'Гості'], ['mail', 'Запрошення'], ['send', 'Розсилка'], ['armchair', 'Зала й місця'], ['wallet', 'Бюджет'], ['clock', 'План дня'], ['printer', 'Друк']];

const side = (active) => `
<aside class="side d-only">
  <a class="couple" href="#">${mono}<span><b>Соломія і Данило</b><small class="num">12 червня 2027</small></span></a>
  <nav>${NAV.map(([i, t]) => `<a href="#" class="${t === active ? 'on' : ''}">${icon(i)}${t}</a>`).join('')}</nav>
  <div class="side-foot"><a href="#">${icon('settings')}Налаштування</a>${wordmark()}</div>
</aside>`;

const tabbar = (active) => `
<nav class="tabbar m-only flex">${[['home', 'Головна'], ['users', 'Гості'], ['mail', 'Запрошення'], ['armchair', 'Зала'], ['menu', 'Ще']]
    .map(([i, t]) => `<a href="#" class="${t === active ? 'on' : ''}">${icon(i, 20)}<span>${t}</span></a>`)
    .join('')}</nav>`;

const mtop = (title, action = '') => `<header class="mtop m-only flex">${mono}<b>${title}</b>${action || `<button class="icon-btn" aria-label="Сповіщення">${icon('bell', 20)}</button>`}</header>`;

/* ---------- Couple home ---------- */

const todo = [
  ['done', 'Дата, місто та події', '3 події, поясний час Києва', ''],
  ['done', 'Список гостей', '150 гостей у 62 родинах', ''],
  ['done', 'Оформлення запрошення', 'Шаблон «Оливка», три мови', ''],
  ['now', 'Надіслати запрошення', 'Ще 7 родин не отримали посилання', 'Надіслати'],
  ['now', 'Розсадити гостей', '18 гостей без місця', 'Відкрити залу'],
  ['later', 'Меню для кухні', 'Після 1 травня, коли всі відповідять', ''],
  ['later', 'Картки на столи та список на вході', 'Друк за тиждень до весілля', ''],
];

const meter = (yes, no, total) => `<div class="meter" aria-hidden="true"><i style="width:${(yes / total) * 100}%"></i><u style="width:${(no / total) * 100}%"></u></div>`;
const stat = (name, yes, no, total) => `<div class="stat"><div class="stat-head"><b>${name}</b><span class="num">${yes} з ${total}</span></div>${meter(yes, no, total)}<p class="num">${no} не зможуть, ${total - yes - no} ще не відповіли</p></div>`;

const home = () => ({
  title: 'Головна',
  cls: 'app home',
  body: `
${mtop('Соломія і Данило')}
<div class="shell">
  ${side('Головна')}
  <main class="content">
    <header class="page-head hero">
      <div>
        <p class="kicker num">12 червня 2027, субота · Львів</p>
        <h1>До весілля <span class="num">171</span> день</h1>
      </div>
      <div class="actions d-only"><a class="btn btn-line" href="#">${icon('eye', 16)}Переглянути запрошення</a><a class="btn btn-ink" href="#">${icon('send', 16)}Надіслати</a></div>
    </header>
    <div class="home-grid">
      <section class="todo">
        <div class="sec-head"><h2>Що залишилось</h2><span class="num">3 з 7 зроблено</span></div>
        <ol>${todo
          .map(([s, t, d, a]) => `<li class="${s}"><span class="mark">${s === 'done' ? icon('check', 14) : ''}</span><div><b>${t}</b><p>${d}</p></div>${a ? `<a class="btn ${a === 'Надіслати' ? 'btn-ink' : 'btn-line'} sm" href="#">${a}</a>` : ''}</li>`)
          .join('')}</ol>
      </section>
      <aside class="rail">
        <section class="block">
          <div class="sec-head"><h2>Відповіді</h2><a class="link" href="#">Усі гості</a></div>
          ${stat('Церемонія', 96, 8, 150)}${stat('Вечеря', 104, 6, 150)}${stat('Другий день', 31, 5, 40)}
        </section>
        <section class="block feed">
          <div class="sec-head"><h2>Останні зміни</h2></div>
          <ul>
            <li><b>Ковальчуки</b><p>Прийдуть учотирьох, двоє дитячих меню</p><time>Сьогодні, 09:14</time></li>
            <li><b>Юрій Бойко</b><p>Не зможе бути на вечері. Звільніть місце за столом 12</p><time>Учора, 21:40</time></li>
            <li><b>Остап Гнатюк</b><p>Додав супутницю: Дарина Савчук</p><time>Учора, 18:02</time></li>
          </ul>
        </section>
      </aside>
    </div>
  </main>
</div>
${tabbar('Головна')}`,
});

/* ---------- Guests ---------- */

const ST = { yes: ['check', 'Буде'], no: ['x', 'Не буде'], wait: ['clock', 'Чекаємо'], none: ['minus', 'Не запрошені'] };
const status = (s) => `<span class="st ${s}">${icon(ST[s][0], 14)}${ST[s][1]}</span>`;
const linkBadge = (l) => `<span class="badge ${l === 'Не надіслано' ? 'warn' : l === 'Відповіли' ? 'ok' : ''}">${l}</span>`;

const guests = () => ({
  title: 'Гості',
  cls: 'app guests',
  body: `
${mtop('Гості', `<button class="icon-btn" aria-label="Додати гостя">${icon('plus', 20)}</button>`)}
<div class="shell">
  ${side('Гості')}
  <main class="content">
    <header class="page-head">
      <div class="d-only"><h1>Гості</h1><p class="sub num">150 гостей у 62 родинах · 41 дитина · 9 супутників</p></div>
      <div class="actions d-only"><a class="btn btn-line" href="#">${icon('upload', 16)}Імпорт</a><a class="btn btn-line" href="#">${icon('download', 16)}Експорт</a><a class="btn btn-ink" href="#">${icon('plus', 16)}Додати родину</a></div>
    </header>
    <nav class="tabs"><a class="on" href="#">Усі <span class="num">150</span></a><a href="#">Церемонія <span class="num">150</span></a><a href="#">Вечеря <span class="num">150</span></a><a href="#">Другий день <span class="num">40</span></a></nav>
    <div class="filters">
      <label class="search">${icon('search', 16)}<input placeholder="Ім'я, родина або телефон" aria-label="Пошук гостя"></label>
      <button class="chip">Прийдуть <span class="num">104</span></button>
      <button class="chip">Без відповіді <span class="num">40</span></button>
      <button class="chip on">Не надіслано <span class="num">7</span></button>
      <button class="chip d-only">Без місця <span class="num">18</span></button>
      <button class="chip d-only">${icon('sliders-horizontal', 16)}Фільтри</button>
    </div>
    <div class="bulk"><span><b class="num">2</b> родини вибрано</span><a class="btn btn-line sm" href="#">${icon('send', 16)}Надіслати посилання</a><a class="btn btn-quiet sm d-only" href="#">Позначити надісланими</a></div>
    <table class="gt d-only">
      <thead><tr><th class="c"><span class="box"></span></th><th>Ім'я</th><th>Церемонія</th><th>Вечеря</th><th>Другий день</th><th>Страва</th><th class="r">Стіл</th></tr></thead>
      ${households
        .map((h, hi) => `<tbody><tr class="hh"><td class="c"><span class="box ${hi === 3 || hi === 5 ? 'on' : ''}">${hi === 3 || hi === 5 ? icon('check', 12) : ''}</span></td><th colspan="7"><div>${h.name}<small>${h.group}</small>${linkBadge(h.link)}</div></th></tr>${h.people
          .map(([n, tag, a, b, c, dish, table]) => `<tr><td></td><td class="name">${n}${tag ? `<span class="tag">${tag}</span>` : ''}</td><td>${status(a)}</td><td>${status(b)}</td><td>${status(c)}</td><td class="dish">${dish || '—'}</td><td class="r num">${table ?? '—'}</td></tr>`)
          .join('')}</tbody>`)
        .join('')}
    </table>
    <ul class="cards m-only">
      ${households
        .slice(0, 4)
        .map((h) => `<li><div class="hh-head"><div><b>${h.name}</b><small>${h.group}</small></div>${linkBadge(h.link)}<button class="icon-btn" aria-label="Дії з родиною">${icon('ellipsis', 20)}</button></div><ul>${h.people
          .map(([n, tag, , b, , dish, table]) => `<li><span class="name">${n}${tag ? `<span class="tag">${tag}</span>` : ''}</span>${status(b)}<small>${dish ? dish + (table ? (typeof table === 'string' ? ' · президія' : ' · стіл ' + table) : '') : 'Вечеря'}</small></li>`)
          .join('')}</ul></li>`)
        .join('')}
    </ul>
  </main>
</div>
${tabbar('Гості')}`,
});

/* ---------- Hall editor ---------- */

const chair = (n, cls = '') => `<li class="${cls}">${icon('move', 14)}<span>${n}</span></li>`;
const unseated = [
  ['Шевченки-Левицькі', 'Друзі', ['Тарас', 'Уляна']],
  ['Родина Гриців', 'Родина нареченого', ['Михайло', 'Стефанія', 'Данилко', 'Ліза']],
  ['Університет', 'Без родини', ['Роксолана Петрик', 'Арсен Лозинський', 'Мирослава Дяк']],
];

const tool = (i, label, on = false) => `<button class="tool ${on ? 'on' : ''}" aria-label="${label}" title="${label}">${icon(i, 18)}</button>`;

const hall = () => ({
  title: 'Зала й місця',
  cls: 'hall',
  body: `
<div class="editor d-only">
  <header class="ebar">
    <div class="ebar-l"><a class="tool" href="#" aria-label="Назад">${icon('arrow-left')}</a><b>Велика зала</b><button class="drop">Вечеря ${icon('chevron-down', 14)}</button><span class="saved">${icon('check', 14)}Збережено</span></div>
    <div class="tools">
      ${tool('mouse-pointer-2', 'Вибір', true)}${tool('hand', 'Рука')}<i></i>
      ${tool('circle', 'Круглий стіл')}${tool('square', 'Прямокутний стіл')}${tool('rectangle-horizontal', 'Банкетний стіл')}${tool('shapes', 'Сцена, бар, колона')}${tool('type', 'Підпис')}<i></i>
      ${tool('magnet', 'Прив’язка', true)}${tool('grid-3x3', 'Сітка', true)}<i></i>
      ${tool('undo-2', 'Скасувати')}${tool('redo-2', 'Повернути')}
    </div>
    <div class="ebar-r"><button class="btn btn-quiet sm">${icon('history', 16)}Версії</button><button class="btn btn-line sm">${icon('printer', 16)}Друк</button><button class="btn btn-ink sm">${icon('wand-sparkles', 16)}Запропонувати розсадку</button></div>
  </header>
  <aside class="gpanel">
    <div class="gp-head"><h2>Без місця <span class="num">18</span></h2><p class="num">132 з 150 за столами</p></div>
    <label class="search">${icon('search', 16)}<input placeholder="Знайти гостя" aria-label="Знайти гостя"></label>
    <div class="seg wide"><label class="choice on">Без місця</label><label class="choice">Усі</label><label class="choice">Правила <span class="num">4</span></label></div>
    ${unseated.map(([h, g, p], i) => `<section class="grp"><header><div><b>${h}</b><small>${g}</small></div>${g === 'Без родини' ? '' : `<button class="btn btn-quiet xs">Посадити разом</button>`}</header><ul>${p.map((n, k) => chair(n, i === 0 && k === 0 ? 'drag' : '')).join('')}</ul></section>`).join('')}
    <div class="warn-note">${icon('triangle-alert', 16)}<p><b>Стіл 3: порушено правило</b>Роман і Павло мають сидіти окремо</p></div>
  </aside>
  <div class="ctx">
    <b>Стіл 11</b>
    <div class="seg"><label class="choice on">${icon('circle', 14)}Круглий</label><label class="choice">${icon('square', 14)}Прямий</label></div>
    <span class="lab">Місць</span><div class="stepper"><button aria-label="Менше місць">${icon('minus', 14)}</button><b class="num">10</b><button aria-label="Більше місць">${icon('plus', 14)}</button></div>
    <span class="lab">Діаметр</span><span class="input num">180 см</span>
    <span class="sp"></span>
    <button class="tool" aria-label="Копіювати">${icon('copy', 16)}</button><button class="tool" aria-label="Повернути">${icon('rotate-cw', 16)}</button><button class="tool" aria-label="Заблокувати">${icon('lock', 16)}</button><button class="tool" aria-label="Видалити">${icon('trash-2', 16)}</button>
  </div>
  <div class="canvas">
    ${planSVG({ selected: 11, guides: true, rule: true, declined: [12, 3] })}
    <div class="zoom"><button aria-label="Зменшити">${icon('zoom-out', 16)}</button><span class="num">100 %</span><button aria-label="Збільшити">${icon('zoom-in', 16)}</button><button aria-label="Вмістити">${icon('maximize', 16)}</button></div>
    <div class="legend"><span><i class="on"></i>зайнято</span><span><i></i>вільно</span><span class="num">18 столів · крок сітки 25 см</span></div>
  </div>
</div>

<div class="phone-seat m-only flex">
  <header class="mtop flex"><a class="icon-btn" href="#" aria-label="Назад">${icon('arrow-left', 20)}</a><b>Вечеря<small class="num">132 з 150 за столами</small></b><button class="icon-btn" aria-label="Увесь план">${icon('maximize', 20)}</button></header>
  <div class="canvas">${planSVG({ selected: 12, viewBox: '800 192 340 356' })}</div>
  <section class="sheet">
    <i class="grab"></i>
    <div class="sheet-head"><div><h2>Стіл 12, місце 9</h2><p>Зайнято 8 з 10</p></div><button class="icon-btn" aria-label="Закрити">${icon('x', 20)}</button></div>
    <label class="search">${icon('search', 18)}<input placeholder="Кого посадити" aria-label="Кого посадити"></label>
    <ul class="pick">
      <li class="fam"><div><b>Шевченки-Левицькі</b><small>Тарас і Уляна, два вільних місця поруч</small></div><button class="btn btn-ink">Удвох</button></li>
      <li><div><b>Роксолана Петрик</b><small>Університет</small></div><button class="btn btn-line">Посадити</button></li>
      <li><div><b>Арсен Лозинський</b><small>Університет</small></div><button class="btn btn-line">Посадити</button></li>
    </ul>
  </section>
</div>`,
});

/* ---------- Studio ---------- */

const rows = [
  ['Соломія і Данило', 'Садиба «Липовий двір», Львів', '12 червня', 171, 74, '132 / 150', 'Надіслати 7 родинам', 'ok', 'Триває'],
  ['Катерина та Михайло', 'Замковий сад, Ужгород', '30 січня', 38, 92, '86 / 90', 'Віддати меню кухні', 'warn', 'Останній місяць'],
  ['Zuzanna i Kacper', 'Dwór pod Lipami, Kraków', '20 березня', 87, 61, '40 / 118', 'Нагадати про дедлайн', 'warn', 'Дедлайн за 6 днів'],
  ['Вікторія та Назар', 'Оранжерея, Київ', '8 травня', 136, 18, '0 / 64', 'Пара ще не в кабінеті', '', 'Підготовка'],
  ['Aleksandra i Piotr', 'Stara Stodoła, Lublin', '17 липня', 206, 0, '—', 'Запросити пару', '', 'Чернетка'],
  ['Мар’яна та Олексій', 'Терраса над Дніпром, Київ', '4 вересня', 255, 0, '—', 'Обрати залу', '', 'Чернетка'],
];

const tent = () => {
  let s = '<rect class="wall" x="4" y="4" width="1142" height="752" rx="190"/><rect class="zone" x="455" y="250" width="240" height="260"/><rect class="fixture" x="475" y="50" width="200" height="50"/>';
  for (const [cx, cy] of [[230, 210], [230, 550], [370, 380], [500, 640], [650, 640], [780, 380], [920, 210], [920, 550], [360, 150], [790, 150]]) {
    s += `<circle class="top" cx="${cx}" cy="${cy}" r="52"/>`;
    for (let i = 0; i < 10; i++) s += `<circle class="seat on" cx="${(cx + 68 * Math.cos(i * 0.628)).toFixed(1)}" cy="${(cy + 68 * Math.sin(i * 0.628)).toFixed(1)}" r="9"/>`;
  }
  return `<svg class="plan" viewBox="0 0 1150 760">${s}</svg>`;
};

const studio = () => ({
  title: 'Студія',
  cls: 'app studio',
  body: `
<div class="shell">
  <aside class="side">
    <a class="couple" href="#"><span class="logo">М</span><span><b>Студія «Мережка»</b><small>Організація весіль, Львів</small></span></a>
    <nav>${[['heart-handshake', 'Весілля'], ['layout-template', 'Шаблони залів'], ['palette', 'Бренд'], ['users', 'Команда'], ['credit-card', 'Оплата']].map(([i, t], k) => `<a href="#" class="${k ? '' : 'on'}">${icon(i)}${t}</a>`).join('')}</nav>
    <div class="side-foot"><p class="plan-note">Тариф Pro<small>Без обмеження кількості весіль</small></p><span class="wordmark">powered by ${w.brand}</span></div>
  </aside>
  <main class="content">
    <header class="page-head">
      <div><h1>Весілля</h1><p class="sub">Шість активних. Найближче через 38 днів, в Ужгороді.</p></div>
      <div class="actions"><label class="search">${icon('search', 16)}<input placeholder="Пара або місто" aria-label="Пошук весілля"></label><a class="btn btn-ink" href="#">${icon('plus', 16)}Нове весілля</a></div>
    </header>
    <nav class="tabs"><a class="on" href="#">Активні <span class="num">6</span></a><a href="#">Чернетки <span class="num">2</span></a><a href="#">Архів <span class="num">14</span></a></nav>
    <table class="wt">
      <thead><tr><th class="c"><span class="box"></span></th><th>Пара</th><th>Дата</th><th>Стан</th><th>Відповіді</th><th class="r">За столами</th><th>Наступний крок</th><th></th></tr></thead>
      <tbody>${rows.map(([n, v, d, days, pct, seat, next, kind, st]) => `<tr><td class="c"><span class="box"></span></td><td><b>${n}</b><small>${v}</small></td><td class="num"><b class="d">${d}</b><small>через ${days} дн.</small></td><td><span class="badge ${kind}">${st}</span></td><td><div class="pct"><div class="meter"><i style="width:${pct}%"></i></div><span class="num">${pct} %</span></div></td><td class="r num">${seat}</td><td class="next">${next}</td><td><button class="tool" aria-label="Дії">${icon('ellipsis', 16)}</button></td></tr>`).join('')}</tbody>
    </table>
    <div class="studio-bottom">
      <section>
        <div class="sec-head"><h2>Шаблони залів</h2><a class="link" href="#">Усі шаблони</a></div>
        <div class="halls">${[['Липовий двір, велика зала', '18 столів, 176 місць'], ['Замковий сад, шатро', '10 столів, 100 місць']].map(([n, d], i) => `<a href="#" class="hallt"><div class="thumb">${i ? tent() : planSVG({ names: false })}</div><b>${n}</b><small>${d}</small></a>`).join('')}</div>
      </section>
      <section class="dl">
        <div class="sec-head"><h2>Найближчі дати</h2></div>
        <ul>
          <li><time class="num">29<small>груд</small></time><p><b>Zuzanna i Kacper</b>Дедлайн відповідей</p></li>
          <li><time class="num">04<small>січ</small></time><p><b>Катерина та Михайло</b>Платіж флористу</p></li>
          <li><time class="num">16<small>січ</small></time><p><b>Катерина та Михайло</b>Меню та розсадка на кухню</p></li>
        </ul>
      </section>
    </div>
  </main>
</div>`,
});

/* ---------- Landing ---------- */

const landing = () => ({
  title: w.brand,
  cls: 'landing',
  body: `
<header class="lnav">${wordmark()}<nav class="d-only"><a href="#">Парам</a><a href="#">Організаторам</a><a href="#">Ціни</a></nav><div><a class="d-only lang-l" href="#">Укр</a><a class="btn btn-line" href="#">Увійти</a></div></header>
<main>
  <section class="lhero">
    <div class="copy">
      <h1>Весілля, зібране в одному місці</h1>
      <p>Запрошення, схоже на друковану листівку. Відповіді гостей без дзвінків. Зала, де кожен знає свій стіл.</p>
      <div class="cta"><a class="btn btn-ink lg" href="#">Почати безкоштовно</a><a class="btn btn-quiet lg" href="#">Подивитися запрошення ${icon('arrow-right', 16)}</a></div>
      <p class="fine">Гості та відповіді без обмежень. Картка не потрібна.</p>
    </div>
    <div class="show" inert>
      <div class="show-card"><div class="scale">${cardA()}</div></div>
      <div class="show-phone"><div class="screen">
        <p class="mini-names">Соломія <em>та</em> Данило</p>
        <h3>Ваша відповідь</h3>
        ${who.map(([n, s]) => `<div class="person"><b>${n}</b>${seg(n + ' демо', s)}</div>`).join('')}
        <span class="btn btn-ink">Надіслати відповідь</span>
      </div></div>
    </div>
  </section>

  <section class="lplan">
    <div class="ltext"><h2>Накресліть залу в сантиметрах і посадіть усіх</h2><p>Стільці стають самі. Родину можна посадити одним рухом, а правила нагадають, кого не варто садити поруч. План друкується в масштабі.</p></div>
    <figure data-bleed><div class="d-only">${planSVG({})}</div><div class="m-only">${planSVG({ selected: 12, viewBox: '800 192 340 356' })}</div><figcaption class="num">Приклад плану: 18 столів, 150 гостей</figcaption></figure>
  </section>

  <section class="lguests">
    <div class="ltext"><h2>Одне посилання на родину</h2><p>Надішліть його в Telegram, Viber або WhatsApp. Гість відповідає без реєстрації, а ви бачите, хто буде на кожній події та що готувати кухні.</p></div>
    <div class="lrows" inert>
      ${households.slice(0, 3).map((h) => `<div class="lh"><div class="lh-head"><b>${h.name}</b>${linkBadge(h.link)}</div>${h.people.map(([n, tag, , b, , dish]) => `<div class="lr"><span>${n}${tag ? `<span class="tag">${tag}</span>` : ''}</span><span class="dish">${dish}</span>${status(b)}</div>`).join('')}</div>`).join('')}
    </div>
  </section>

  <section class="lprice">
    <h2>Ціни</h2>
    <dl>
      <div><dt>Пара, безкоштовно<small>Гості, відповіді, сайт і розсадка до 5 столів</small></dt><dd class="num">0 грн</dd></div>
      <div><dt>Пара, повний доступ<small>Разовий платіж: друк, правила розсадки, бюджет і план дня</small></dt><dd class="num">999 грн</dd></div>
      <div><dt>Студія організатора<small>Щомісяця. Ваші пари отримують повний доступ без оплати</small></dt><dd class="num">від $25</dd></div>
    </dl>
  </section>

  <section class="lend">
    ${oliveBranch({ w: 420, h: 120, seed: 21, curveIn: [[12, 84], [130, 34], [270, 96], [408, 44]], leaves: 13, fruits: 3, cls: 'branch' })}
    <h2>Почніть із дати</h2>
    <a class="btn btn-ink lg" href="#">Створити весілля</a>
  </section>
</main>
<footer class="lfoot">${wordmark()}<nav><a href="#">Увійти</a><a href="#">Укр</a><a href="#">Pl</a><a href="#">En</a></nav></footer>`,
});

export const screens = {
  '1-invitation-a': invA, '2-invitation-b': invB, '3-rsvp': rsvp, '4-home': home,
  '5-guests': guests, '6-hall': hall, '7-studio': studio, '8-landing': landing,
};
