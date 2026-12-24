// Direction 2 «Афіша»: gallery poster. Chalk, bottle green, brick and butter; hard rules, square corners, oversized italic serif.
import { icon } from './lib/icons.mjs';
import { citrus } from './lib/botanical.mjs';
import { planSVG, tables } from './lib/plan.mjs';
import { wedding as w, events, households } from './lib/data.mjs';

const wordmark = () => `<span class="wordmark">${w.brand}</span>`;
const roman = ['I', 'II', 'III'];
const programme = () => `<ol class="prog">${events.map((e, i) => `<li><span class="r">${roman[i]}</span><span class="t num">${e.time}</span><b>${e.name}</b><span class="p">${e.place}</span></li>`).join('')}</ol>`;

/* ---------- Invitation A: typographic poster ---------- */

export const cardA = () => `
<article class="pa">
  <div class="pa-top num"><span>12 червня</span><span>Субота</span><span>2027</span></div>
  <h1 data-fit><span>Соломія</span><span><i>і</i> Данило</span></h1>
  <div class="pa-say"><p>Беремо шлюб і дуже хочемо, щоб ви це бачили</p></div>
  <div class="pa-block">
    <div class="big num">12.06</div>
    <p>${w.venue}<br>Львів, початок о 15:00</p>
  </div>
</article>`;

const invA = () => ({
  title: 'Запрошення «Афіша»',
  cls: 'inv-a',
  body: `
<main class="pa-page">
  ${cardA()}
  <section class="pa-info">
    <p class="dear">Дорогі Олено, Ігоре, Марку і Злато</p>
    ${programme()}
    <div class="pa-cta"><a class="btn btn-brick" href="#">Відповісти за родину ${icon('arrow-right', 18)}</a><p>До ${w.deadline}. Займе кілька дотиків.</p></div>
    <nav class="more"><a href="#">Як дістатися</a><a href="#">Подарунок</a><a href="#">У календар</a></nav>
  </section>
</main>`,
});

/* ---------- Invitation B: garden arch with a citrus branch ---------- */

export const cardB = () => `
<article class="pb">
  <div class="arch">
    <div class="hang">${citrus({ w: 420, h: 300, seed: 4 })}</div>
    <p class="over">Весілля в саду</p>
    <h1 data-fit><span>Соломія</span><em>та</em><span>Данило</span></h1>
    <p class="when num">12 червня 2027</p>
    <p class="where">${w.venue}, Львів</p>
  </div>
</article>`;

const invB = () => ({
  title: 'Запрошення «Лимонна арка»',
  cls: 'inv-b',
  body: `
<main class="pb-page">
  ${cardB()}
  <section class="pb-info">
    <p class="dear">Дорогі Олено та Ігоре</p>
    <p class="lead">Накриємо столи під деревами і будемо разом до ночі.</p>
    ${programme()}
    <div class="pa-cta"><a class="btn btn-butter" href="#">Відповісти за родину</a><p>Чекаємо на відповідь до ${w.deadline}</p></div>
  </section>
</main>`,
});

/* ---------- RSVP, organised by person ---------- */

const yn = (state) => `<span class="yn"><label class="choice ${state === 'y' ? 'on' : ''}">Так</label><label class="choice ${state === 'n' ? 'on no' : ''}">Ні</label></span>`;
const person = (name, age, c, d, dish) => `
<section class="who">
  <h2>${name}${age ? `<small>${age}</small>` : ''}</h2>
  <div class="q"><span><b>Церемонія</b><small class="num">15:00</small></span>${yn(c)}</div>
  <div class="q"><span><b>Вечеря</b><small class="num">17:00</small></span>${yn(d)}</div>
  ${dish ? `<div class="dishes" role="radiogroup" aria-label="Страва">${dish[0].map((x, i) => `<label class="choice ${i === dish[1] ? 'on' : ''}">${x}</label>`).join('')}</div>` : ''}
</section>`;

const MENU = ['Качка', 'Судак', 'Лазанія'];
const rsvp = () => ({
  title: 'Відповідь на запрошення',
  cls: 'rsvp',
  body: `
<main class="form">
  <header class="fh">
    <div class="fh-top"><span>Соломія і Данило</span><nav><a class="on" href="#">Укр</a><a href="#">Pl</a><a href="#">En</a></nav></div>
    <h1>Хто прийде</h1>
    <p>Ковальчуки, чотири особи. Відповідь можна змінити до\u00a01\u00a0травня.</p>
  </header>
  ${person('Олена', '', 'y', 'y', [MENU, 1])}
  ${person('Ігор', '', 'y', 'y', [MENU, 0])}
  ${person('Марко', '4–12 років', 'y', 'y', [['Дитяче меню', 'Доросле'], 0])}
  ${person('Злата', '0–3 роки', 'y', 'n', null)}
  <section class="who">
    <h2>Дорога і ночівля</h2>
    <label class="choice ck"><i class="sq on">${icon('check', 16)}</i><span>Потрібен трансфер зі Львова<small>Автобус о 13:30 від Оперного театру</small></span></label>
    <label class="choice ck"><i class="sq"></i><span>Потрібне місце на ніч</span></label>
  </section>
  <section class="who">
    <h2>Для кухні</h2>
    <label class="field"><span>Алергії та особливості харчування</span><textarea rows="2" placeholder="Наприклад: у Марка алергія на горіхи"></textarea></label>
    <label class="choice ck consent"><i class="sq"></i><span>Я відповідаю за вказаних людей, і вони згодні, щоб ці відомості побачили пара та кухня<small>Без цієї позначки поле не збережеться</small></span></label>
  </section>
  <section class="who">
    <h2>Парі</h2>
    <label class="field"><span>Кілька слів, якщо хочеться</span><textarea rows="3">Приїдемо трохи раніше, щоб обійняти вас до церемонії</textarea></label>
  </section>
  <footer class="submit"><button class="btn btn-brick" type="button">Надіслати відповідь ${icon('arrow-right', 18)}</button></footer>
</main>`,
});

/* ---------- shell ---------- */

const NAV = [['home', 'Головна'], ['users', 'Гості'], ['mail', 'Листівка'], ['send', 'Розсилка'], ['armchair', 'Зала'], ['wallet', 'Бюджет'], ['clock', 'План дня'], ['printer', 'Друк']];
const rail = (on) => `<aside class="rail d-only"><a class="mono" href="#">С·Д</a><nav>${NAV.map(([i, t]) => `<a href="#" class="${t === on ? 'on' : ''}">${icon(i, 20)}<span>${t}</span></a>`).join('')}</nav><a class="set" href="#">${icon('settings', 20)}<span>Опції</span></a></aside>`;
const mbar = (on) => `<nav class="mbar m-only flex">${[['home', 'Головна'], ['users', 'Гості'], ['mail', 'Листівка'], ['armchair', 'Зала'], ['menu', 'Ще']].map(([i, t]) => `<a href="#" class="${t === on ? 'on' : ''}">${icon(i, 20)}<span>${t}</span></a>`).join('')}</nav>`;
const strip = (right) => `<div class="strip"><span>Соломія і Данило</span><span class="num d-only">12 червня 2027, Львів</span><span class="right">${right}</span></div>`;

/* ---------- home ---------- */

const todo = [
  ['done', 'Дата та події', 'Три події, київський час'],
  ['done', 'Гості', '150 людей, 62 родини'],
  ['done', 'Листівка', '«Афіша», три мови'],
  ['now', 'Надіслати запрошення', 'Сім родин ще чекають', 'Надіслати'],
  ['now', 'Розсадити гостей', '18 людей без місця', 'До зали'],
  ['', 'Меню для кухні', 'Після 1 травня'],
  ['', 'Друк карток і списку', 'За тиждень до весілля'],
];

const home = () => ({
  title: 'Головна',
  cls: 'app home',
  body: `
<div class="shell">
  ${rail('Головна')}
  <main class="content">
    ${strip(`<a href="#">${icon('eye', 16)}Листівка</a>`)}
    <section class="count">
      <div class="n"><b class="num">171</b><span>день<br>до весілля</span></div>
      <dl class="rsvps">
        ${[['Церемонія', 96, 150, 8], ['Вечеря', 104, 150, 6], ['Другий день', 31, 40, 5]].map(([n, y, t, no]) => `<div><dt>${n}</dt><dd class="num">${y}<small>з ${t}</small></dd><div class="bar"><i style="width:${(y / t) * 100}%"></i></div><p class="num">${no} не прийдуть</p></div>`).join('')}
      </dl>
    </section>
    <div class="cols">
      <section>
        <h2 class="rule-h">Що залишилось <span class="num">3 з 7</span></h2>
        <ol class="todo">${todo.map(([s, t, d, a], i) => `<li class="${s}"><span class="i num">${i + 1}</span><div><b>${t}</b><p>${d}</p></div>${s === 'done' ? `<span class="ok">${icon('check', 20)}</span>` : a ? `<a class="btn ${i === 3 ? 'btn-brick' : 'btn-line'}" href="#">${a}</a>` : ''}</li>`).join('')}</ol>
      </section>
      <section class="feed">
        <h2 class="rule-h">Нове</h2>
        <ul>
          <li><time class="num">09:14</time><p><b>Ковальчуки</b> прийдуть учотирьох, двоє дитячих меню</p></li>
          <li><time>Учора</time><p><b>Юрій Бойко</b> не зможе бути на вечері. Звільніть місце за столом 12</p></li>
          <li><time>Учора</time><p><b>Остап Гнатюк</b> додав супутницю Дарину Савчук</p></li>
          <li><time>Пн</time><p><b>Мельники</b> обрали качку та лазанію</p></li>
        </ul>
      </section>
    </div>
  </main>
</div>
${mbar('Головна')}`,
});

/* ---------- guests ---------- */

const mark = { yes: ['Буде', icon('check', 12)], no: ['Не буде', icon('x', 12)], wait: ['Чекаємо', ''], none: ['Не запрошені', icon('minus', 12)] };
const m = (s, text = false) => `<span class="mk ${s}"><i title="${mark[s][0]}">${mark[s][1]}</i>${text ? mark[s][0] : `<em>${mark[s][0]}</em>`}</span>`;

const guests = () => ({
  title: 'Гості',
  cls: 'app guests',
  body: `
<div class="shell">
  ${rail('Гості')}
  <main class="content">
    ${strip(`<a href="#">${icon('upload', 16)}Імпорт</a><a href="#" class="d-only">${icon('download', 16)}Експорт</a>`)}
    <header class="title"><h1>Гості</h1><a class="btn btn-brick" href="#">${icon('plus', 18)}<span>Родина</span></a></header>
    <nav class="sum">
      <a href="#" class="on"><b class="num">150</b>усі</a><a href="#"><b class="num">104</b>прийдуть</a><a href="#"><b class="num">40</b>мовчать</a><a href="#"><b class="num">18</b>без місця</a><a href="#" class="d-only"><b class="num">7</b>не надіслано</a>
    </nav>
    <div class="tools">
      <label class="search">${icon('search', 18)}<input placeholder="Ім'я, родина або телефон" aria-label="Пошук гостя"></label>
      <button class="btn btn-line d-only">Подія: усі ${icon('chevron-down', 16)}</button>
      <button class="btn btn-line">${icon('sliders-horizontal', 16)}Фільтри</button>
    </div>
    <table class="gt d-only">
      <thead><tr><th>Родина</th><th>Гість</th><th class="ev">Церемонія</th><th class="ev">Вечеря</th><th class="ev">Другий день</th><th>Страва</th><th class="r">Стіл</th></tr></thead>
      ${households.map((h) => `<tbody>${h.people.map(([n, tag, a, b, c, dish, t], i) => `<tr>${i ? '' : `<th rowspan="${h.people.length}" class="fam"><b>${h.name}</b><small>${h.group}</small><span class="lnk ${h.link === 'Не надіслано' ? 'due' : ''}">${h.link}</span></th>`}<td>${n}${tag ? `<span class="tag">${tag}</span>` : ''}</td><td class="ev">${m(a)}</td><td class="ev">${m(b)}</td><td class="ev">${m(c)}</td><td>${dish || '—'}</td><td class="r num ${typeof t === 'string' ? '' : 'tn'}">${t ?? '—'}</td></tr>`).join('')}</tbody>`).join('')}
    </table>
    <div class="list m-only">
      <div class="cols-h"><span>Родина і гість</span><span>Церем.</span><span>Вечеря</span><span>2-й день</span></div>
      ${households.slice(0, 4).map((h) => `<section><a class="fam-row" href="#"><b>${h.name}</b><small>${h.link}</small>${icon('chevron-right', 18)}</a>${h.people.map(([n, tag, a, b, c]) => `<div class="pr"><span>${n}${tag ? `<span class="tag">${tag}</span>` : ''}</span>${m(a)}${m(b)}${m(c)}</div>`).join('')}</section>`).join('')}
    </div>
  </main>
</div>
${mbar('Гості')}`,
});

/* ---------- hall ---------- */

const tool = (i, label, on = false) => `<button class="tool ${on ? 'on' : ''}" aria-label="${label}" title="${label}">${icon(i, 20)}</button>`;

const bigTable = () => {
  const t = tables()[11];
  let s = '<svg class="bigt" viewBox="0 0 390 364" role="group" aria-label="Стіл 12"><circle class="top" cx="195" cy="182" r="90"/>';
  t.seats.forEach((name, i) => {
    const a = ((-72 + i * 36) * Math.PI) / 180;
    const x = 195 + 134 * Math.cos(a);
    const y = 182 + 134 * Math.sin(a);
    s += `<g class="st ${name ? 'on' : i === 8 ? 'pick' : 'free'}"><rect x="${(x - 32).toFixed(1)}" y="${(y - 24).toFixed(1)}" width="64" height="48"/><text x="${x.toFixed(1)}" y="${(y + 4.5).toFixed(1)}" text-anchor="middle">${name || i + 1}</text></g>`;
  });
  return `${s}<text class="no" x="195" y="190" text-anchor="middle">12</text><text class="sm" x="195" y="214" text-anchor="middle">8 з 10</text></svg>`;
};

const hall = () => ({
  title: 'Зала',
  cls: 'hall',
  body: `
<div class="editor d-only">
  <aside class="trail">
    <a class="tool" href="#" aria-label="Назад">${icon('arrow-left', 20)}</a><i></i>
    ${tool('mouse-pointer-2', 'Вибір', true)}${tool('hand', 'Рука')}${tool('circle', 'Круглий стіл')}${tool('square', 'Прямокутний стіл')}${tool('rectangle-horizontal', 'Банкетний стіл')}${tool('shapes', 'Сцена, бар, колона')}${tool('type', 'Підпис')}<i></i>
    ${tool('magnet', 'Прив’язка', true)}${tool('grid-3x3', 'Сітка', true)}<span class="sp"></span>${tool('undo-2', 'Скасувати')}${tool('redo-2', 'Повернути')}
  </aside>
  <div class="canvas">
    ${planSVG({ selected: 11, guides: true, rule: true, declined: [12, 3], square: true, viewBox: '-10 -40 1170 860' })}
    <div class="plan-title"><h1>Велика зала</h1><span>Вечеря, збережено</span></div>
    <div class="zoom"><button aria-label="Зменшити">${icon('minus', 16)}</button><span class="num">100 %</span><button aria-label="Збільшити">${icon('plus', 16)}</button><button aria-label="Вмістити">${icon('maximize', 16)}</button></div>
    <p class="hint num">Крок сітки 25 см · зала 18 × 12 м</p>
  </div>
  <aside class="panel">
    <div class="p-act"><button class="btn btn-brick">${icon('wand-sparkles', 16)}Розсадити</button><button class="btn btn-line" aria-label="Друк">${icon('printer', 16)}</button><button class="btn btn-line" aria-label="Версії">${icon('history', 16)}</button></div>
    <section class="insp">
      <h2><span class="num">11</span>Круглий стіл<span class="acts"><button class="tool" aria-label="Копіювати">${icon('copy', 16)}</button><button class="tool" aria-label="Заблокувати">${icon('lock', 16)}</button><button class="tool" aria-label="Видалити">${icon('trash-2', 16)}</button></span></h2>
      <dl><div><dt>Місць</dt><dd class="step">${icon('minus', 14)}<b class="num">10</b>${icon('plus', 14)}</dd></div><div><dt>Діаметр</dt><dd class="num">180 см</dd></div><div><dt>Поворот</dt><dd class="num">0°</dd></div></dl>
    </section>
    <section class="un">
      <h3>Без місця <span class="num">18 з 150</span></h3>
      <label class="search">${icon('search', 16)}<input placeholder="Знайти гостя" aria-label="Знайти гостя"></label>
      ${[['Шевченки-Левицькі', ['Тарас', 'Уляна']], ['Родина Гриців', ['Михайло', 'Стефанія', 'Данилко', 'Ліза']], ['Університет', ['Роксолана Петрик', 'Арсен Лозинський', 'Мирослава Дяк']]].map(([g, p]) => `<div class="g"><h4>${g}<button>разом</button></h4><ul>${p.map((n) => `<li>${n}</li>`).join('')}</ul></div>`).join('')}
    </section>
    <p class="warn">${icon('triangle-alert', 16)}<span><b>Стіл 3.</b> Роман і Павло мають сидіти окремо</span></p>
  </aside>
</div>

<div class="pseat m-only flex">
  <header class="ph"><a class="ib" href="#" aria-label="Назад">${icon('arrow-left', 20)}</a><b>Вечеря</b><span class="num">132 / 150</span><button class="ib" aria-label="Увесь план">${icon('maximize', 20)}</button></header>
  <nav class="picker num">${[9, 10, 11, 12, 13, 14, 15].map((n) => `<a href="#" class="${n === 12 ? 'on' : ''}">${n}</a>`).join('')}</nav>
  <div class="stagep">${bigTable()}</div>
  <section class="drawer">
    <h2>Місце 9 вільне</h2>
    <ul>
      <li><span><b>Шевченки-Левицькі</b><small>Тарас і Уляна сядуть поруч</small></span><button class="btn btn-brick">Удвох</button></li>
      <li><span><b>Роксолана Петрик</b><small>Університет</small></span><button class="btn btn-line">Посадити</button></li>
      <li><span><b>Арсен Лозинський</b><small>Університет</small></span><button class="btn btn-line">Посадити</button></li>
    </ul>
  </section>
</div>`,
});

/* ---------- studio: an agenda by month ---------- */

const months = [
  ['Січень', [['30', 'сб', 'Катерина та Михайло', 'Замковий сад, Ужгород', 92, '86 / 90', 'Віддати меню кухні', true]]],
  ['Березень', [['20', 'сб', 'Zuzanna i Kacper', 'Dwór pod Lipami, Kraków', 61, '40 / 118', 'Нагадати про дедлайн', true]]],
  ['Травень', [['08', 'сб', 'Вікторія та Назар', 'Оранжерея, Київ', 18, '0 / 64', 'Запросити пару в кабінет']]],
  ['Червень', [['12', 'сб', 'Соломія і Данило', 'Садиба «Липовий двір», Львів', 74, '132 / 150', 'Надіслати 7 родинам']]],
  ['Липень', [['17', 'сб', 'Aleksandra i Piotr', 'Stara Stodoła, Lublin', 0, '—', 'Запросити пару']]],
  ['Вересень', [['04', 'сб', 'Мар’яна та Олексій', 'Терраса над Дніпром, Київ', 0, '—', 'Обрати залу']]],
];

const studio = () => ({
  title: 'Студія',
  cls: 'app studio',
  body: `
<header class="top"><span class="brand">Мережка</span><nav>${['Весілля', 'Шаблони залів', 'Бренд', 'Команда', 'Оплата'].map((t, i) => `<a href="#" class="${i ? '' : 'on'}">${t}</a>`).join('')}</nav><span class="by">powered by ${w.brand}</span></header>
<main class="st-main">
  <section class="lead">
    <h1>Сезон <br><i>2027</i></h1>
    <p>Шість активних весіль. Найближче через 38 днів.</p>
    <a class="btn btn-brick" href="#">${icon('plus', 18)}Нове весілля</a>
    <dl class="next">
      <div><dt class="num">29.12</dt><dd>Дедлайн відповідей, Zuzanna i Kacper</dd></div>
      <div><dt class="num">04.01</dt><dd>Платіж флористу, Катерина та Михайло</dd></div>
      <div><dt class="num">16.01</dt><dd>Меню на кухню, Катерина та Михайло</dd></div>
    </dl>
  </section>
  <section class="agenda">
    <div class="ag-h"><span>Дата</span><span>Пара і місце</span><span>Відповіді</span><span>За столами</span><span>Наступний крок</span></div>
    ${months.map(([mo, list]) => `<div class="month"><h2>${mo}</h2>${list.map(([d, wd, n, v, p, seats, next, hot]) => `<a class="ag" href="#"><span class="day num">${d}<small>${wd}</small></span><span><b>${n}</b><small>${v}</small></span><span class="pc"><b class="num">${p}<small>%</small></b><span class="bar"><i style="width:${p}%"></i></span></span><span class="num">${seats}</span><span class="nx ${hot ? 'hot' : ''}">${next}</span></a>`).join('')}</div>`).join('')}
  </section>
</main>`,
});

/* ---------- landing ---------- */

const landing = () => ({
  title: w.brand,
  cls: 'landing',
  body: `
<header class="ln">${wordmark()}<nav class="d-only"><a href="#">Парам</a><a href="#">Організаторам</a><a href="#">Ціни</a></nav><a class="btn btn-line" href="#">Увійти</a></header>
<main>
  <section class="hero">
    <h1><span>Запросіть.</span> <span>Порахуйте.</span> <span><i>Посадіть.</i></span></h1>
    <div class="hero-row">
      <p>Листівка для гостей, їхні відповіді та план зали з іменами. Все весілля на одному аркуші.</p>
      <div class="cta"><a class="btn btn-brick lg" href="#">Почати безкоштовно ${icon('arrow-right', 18)}</a><small>Гості та відповіді без обмежень</small></div>
    </div>
  </section>
  <section class="mosaic">
    <figure class="m-card" inert><div class="scale">${cardB()}</div></figure>
    <figure class="m-plan" data-bleed><div class="d-only">${planSVG({ square: true })}</div><div class="m-only">${planSVG({ square: true, viewBox: '800 192 340 356' })}</div><figcaption>Зала в сантиметрах, стільці стають самі</figcaption></figure>
    <figure class="m-reply" inert>
      <h3>Відповідь за всю родину</h3>
      ${[['Олена', 'y'], ['Ігор', 'y'], ['Марко', 'y'], ['Злата', 'n']].map(([n, s]) => `<div class="q"><b>${n}</b>${yn(s)}</div>`).join('')}
      <span class="btn btn-brick">Надіслати відповідь</span>
      <figcaption>Одне посилання в Telegram, Viber чи WhatsApp. Без реєстрації.</figcaption>
    </figure>
  </section>
  <section class="steps">
    <h2>Для пари і для того, хто веде десятки весіль</h2>
    <div class="two">
      <div><h3>Пара</h3><p>Створює весілля, надсилає запрошення, бачить, хто прийде, і розсаджує гостей. Оплата одна, без підписки.</p></div>
      <div><h3>Студія</h3><p>Тримає всі дати в одному списку, малює залу майданчика один раз і запрошує пару співавтором під власним брендом.</p></div>
    </div>
  </section>
  <section class="price">
    <h2>Ціни</h2>
    <table>
      <tbody>
        <tr><th>Пара, старт<small>Гості, відповіді, сайт, розсадка до 5 столів</small></th><td class="num">0 грн</td></tr>
        <tr><th>Пара, повний доступ<small>Один платіж: друк, правила, бюджет, план дня</small></th><td class="num">999 грн</td></tr>
        <tr><th>Студія<small>Щомісяця, пари студії не платять окремо</small></th><td class="num">від $25</td></tr>
      </tbody>
    </table>
  </section>
</main>
<footer class="lf"><h2>Почніть із дати</h2><a class="btn btn-butter lg" href="#">Створити весілля</a><div>${wordmark()}<nav><a href="#">Укр</a><a href="#">Pl</a><a href="#">En</a></nav></div></footer>`,
});

export const screens = {
  '1-invitation-a': invA, '2-invitation-b': invB, '3-rsvp': rsvp, '4-home': home,
  '5-guests': guests, '6-hall': hall, '7-studio': studio, '8-landing': landing,
};
