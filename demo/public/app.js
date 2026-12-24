// Everything is written with textContent, so no reply can ever become HTML.
const $ = (id) => document.getElementById(id);
const form = $('controls');
let request = 0;
let aiOn = false;

// The story in everyday words. The amounts, statuses and advice come from the real check.
// link: "sent" = the message arrived, "lost" = it did not get through, "none" = there was no payment to report.
const STORY = {
  server_down: { customer: 'Pays AED 200', link: 'lost', note: 'Message can’t get in: the website is down', why: 'The payment worked, but your website was down when the payment company sent the message. So the order was never updated.' },
  database_error: { customer: 'Pays AED 200', link: 'lost', note: 'Message arrives 3 times, but saving fails', why: 'The payment worked and the message arrived, but your database had an error. So the order was never updated.' },
  wrong_secret: { customer: 'Pays AED 200', link: 'lost', note: 'Message refused: the secret key is wrong', why: 'The payment worked, but your website did not trust the message, because the secret key saved on it is wrong.' },
  ignored_event: { customer: 'Pays AED 200', link: 'sent', note: 'Message arrives, but your code skips it', why: 'The payment worked and the message arrived. Your code answered “OK” but did not update the order.' },
  paid_late: { customer: 'Pays AED 200', link: 'sent', note: 'Message arrives after the order is cancelled', why: 'The order was cancelled, but the payment link still worked. Now you have the customer’s money and no order.' },
  fake_success: { customer: 'Opens the “thank you” page', link: 'none', money: false, note: 'No payment, so no message', why: 'No money came in. Your shop trusted the “thank you” page instead of checking with the payment company.' },
  changed_price: { customer: 'Pays only AED 1', link: 'sent', note: 'Message arrives: paid AED 1', why: 'The order costs AED 200, but only AED 1 was paid. Someone may have changed the price at checkout.' },
  charged_twice: { customer: 'Pays AED 200 twice', link: 'sent', note: 'Message arrives', why: 'Two payments went through for one order. The customer may have pressed pay again.' },
  healthy: { customer: 'Pays AED 200', link: 'sent', note: 'Message arrives', why: 'The money and the order agree, so nobody gets an alert.' },
};
const STATUS = { paid: 'Paid', unpaid: 'Unpaid', cancelled: 'Cancelled', refunded: 'Refunded' };
const NAMES = { myfatoorah: 'MyFatoorah', telr: 'Telr', stripe: 'Stripe' };
const picked = () => ({ scenario: form.elements.scenario.value, gateway: gatewayMenu.value });
const short = (text) => text.replace(/\.00\b/, '');

/** A small styled menu. Works with mouse, touch, keyboard and screen readers. */
function createMenu(id, onPick) {
  const root = $(id);
  const button = root.querySelector('button');
  const list = root.querySelector('[role=listbox]');
  const options = [...list.querySelectorAll('[role=option]')];
  let value = options[0].dataset.value;
  let active = 0;
  let typed = ''; let typedAt = 0;
  const isOpen = () => !list.hidden;
  const show = () => {
    options.forEach((option, i) => { option.setAttribute('aria-selected', String(option.dataset.value === value)); option.classList.toggle('active', i === active); });
    $(`${id}-text`).textContent = options.find((option) => option.dataset.value === value).textContent;
  };
  const move = (to) => {
    active = Math.max(0, Math.min(options.length - 1, to)); show();
    button.setAttribute('aria-activedescendant', options[active].id);
    options[active].scrollIntoView({ block: 'nearest' });
  };
  const open = () => { list.hidden = false; button.setAttribute('aria-expanded', 'true'); move(options.findIndex((option) => option.dataset.value === value)); };
  const close = () => { list.hidden = true; button.setAttribute('aria-expanded', 'false'); button.removeAttribute('aria-activedescendant'); };
  const pick = (i) => { const changed = options[i].dataset.value !== value; value = options[i].dataset.value; show(); close(); if (changed) onPick(value); };

  button.addEventListener('click', () => (isOpen() ? close() : open()));
  button.addEventListener('keydown', (event) => {
    const { key } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (key === 'Tab') { if (isOpen()) close(); return; }
    if (key === 'Escape') { if (isOpen()) { event.preventDefault(); close(); } return; }
    const steps = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: options.length - 1 };
    if (Object.hasOwn(steps, key)) { event.preventDefault(); if (isOpen()) move(steps[key]); else open(); return; }
    if ((key === 'Enter' || key === ' ') && isOpen()) { event.preventDefault(); pick(active); return; }
    if (key.length === 1 && key !== ' ') { // Type a letter to jump to a choice.
      typed = event.timeStamp - typedAt < 700 ? typed + key.toLowerCase() : key.toLowerCase(); typedAt = event.timeStamp;
      const found = options.findIndex((option) => option.textContent.toLowerCase().startsWith(typed));
      if (found >= 0) { if (!isOpen()) open(); move(found); }
    }
  });
  list.addEventListener('pointerdown', (event) => event.preventDefault()); // Keep the focus on the button.
  list.addEventListener('click', (event) => { const option = event.target.closest('[role=option]'); if (option) pick(options.indexOf(option)); });
  list.addEventListener('pointermove', (event) => { const i = options.indexOf(event.target.closest('[role=option]')); if (i >= 0 && i !== active) { active = i; show(); button.setAttribute('aria-activedescendant', options[i].id); } });
  document.addEventListener('pointerdown', (event) => { if (isOpen() && !root.contains(event.target)) close(); });
  button.addEventListener('blur', () => close());
  show();
  return { get value() { return value; }, set value(next) { if (options.some((option) => option.dataset.value === next)) { value = next; show(); } } };
}

async function post(path, body) {
  let response;
  try { response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new Error('Could not reach the demo. Check your connection and try again.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'Something went wrong. Try again in a minute.');
  return data;
}

const label = (id, text, mood = '') => { $(id).textContent = text; $(id).className = mood; };
function play(kind = 'play') {
  const [road, answer] = [$('road'), $('answer')];
  road.classList.remove('play'); answer.classList.remove('play', 'recheck');
  void answer.offsetWidth; // Restarts the animation.
  if (kind === 'play') road.classList.add('play');
  answer.classList.add(kind);
}

async function check(fixed = false) {
  const mine = ++request;
  const { scenario, gateway } = picked();
  const story = STORY[scenario];
  // Only a slow reply shows the waiting logo by itself. A quick one goes straight to the animation.
  const slow = setTimeout(() => $('answer').classList.add('loading'), 120);
  let data;
  try { data = await post('/api/check', { scenario, gateway, fixed }); }
  catch (error) {
    clearTimeout(slow);
    if (mine !== request) return;
    $('answer').classList.remove('loading', 'play', 'recheck');
    $('title').textContent = error.message; $('why').textContent = '';
    $('badge').textContent = 'Not available'; $('badge').className = 'badge bad';
    for (const id of ['do-row', 'fix', 'ask', 'ai', 'tech']) $(id).hidden = true;
    return;
  }
  clearTimeout(slow);
  if (mine !== request) return; // A newer choice was made while waiting.
  $('answer').classList.remove('loading');
  const bad = data.finding !== null;
  const received = data.gateway.length > 1 ? 'Got AED 200 twice' : short(data.gateway[0]).replace('Paid, ', 'Got ').replace(/^Declined.*/, 'No money received');
  $('g-name').textContent = NAMES[gateway];
  label('t1', story.customer);
  label('t2', received, story.money === false ? 'bad' : '');
  label('t3', `Order: ${STATUS[data.shop.status]}`, bad ? 'bad' : 'good');
  $('t-link').textContent = fixed ? 'The order was corrected by hand' : story.note;
  $('road').className = `road ${story.link === 'lost' && !fixed ? 'lost' : ''} ${story.link === 'none' ? 'nonote' : ''} ${story.money === false ? 'nomoney' : ''}`;
  $('badge').textContent = bad ? `1 problem found in ${data.ordersChecked} orders` : fixed ? 'Fixed' : `${data.ordersChecked} orders checked`;
  $('badge').className = `badge ${bad ? 'bad' : 'good'}`;
  $('title').textContent = bad ? data.finding.title.replace('your system', 'the shop').replaceAll('.00', '') : fixed ? 'The money and the order agree again' : 'No problems found';
  $('why').textContent = fixed ? 'The tool checked again and found nothing wrong.' : story.why;
  $('do-row').hidden = !bad; $('tech').hidden = !bad; $('ai').hidden = true;
  $('fix').hidden = !data.canFix; $('ask').hidden = !(bad && aiOn);
  $('ask').disabled = false; $('ask').textContent = 'Ask the AI to explain';
  if (bad) { $('action').textContent = data.finding.action; $('message').textContent = data.message; $('sees').textContent = data.aiSees.join('\n'); }
  $('ai-wait').hidden = true;
  play(fixed ? 'recheck' : 'play');
}

async function ask() {
  const mine = request;
  const button = $('ask');
  button.disabled = true; $('ai').hidden = true; $('ai-wait').hidden = false;
  let summary; let checks = []; let done = false;
  try { ({ summary, whatToCheck: checks } = await post('/api/explain', picked())); done = true; } catch (error) { summary = error.message; }
  if (mine !== request) return;
  $('ai-wait').hidden = true;
  button.hidden = done; button.disabled = false; button.textContent = 'Ask the AI to explain';
  $('ai-summary').textContent = summary;
  $('ai-checks').replaceChildren(...checks.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
  $('ai').hidden = false;
}

// Small screens show a menu instead of the list. Both always show the same choice.
const problemMenu = createMenu('pick', (value) => { form.elements.scenario.value = value; check(); });
const gatewayMenu = createMenu('gateway', () => check());
/** The logo draws itself, then flies to its place in the header while the cover lifts. */
async function intro() {
  const cover = $('intro');
  if (!cover.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { cover.remove(); return; }
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  await Promise.race([Promise.all([document.fonts.ready, pause(Math.max(0, 1250 - performance.now()))]), pause(3000)]);
  const mark = cover.querySelector('.mark');
  mark.style.animation = 'none';
  const from = mark.getBoundingClientRect();
  const to = document.querySelector('.top .logo').getBoundingClientRect();
  const timing = { duration: 550, easing: 'cubic-bezier(.65, 0, .2, 1)', fill: 'forwards' };
  mark.style.transformOrigin = '0 0';
  mark.animate({ transform: ['none', `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.height / from.height})`] }, timing);
  cover.animate({ backgroundColor: ['#08332f', '#08332f00'] }, { ...timing, delay: 150 });
  cover.style.pointerEvents = 'none';
  setTimeout(() => cover.remove(), 710);
}

/** The header turns to glass after a little scrolling. Two limits, so it can't flicker between them. */
const shrink = () => { const glass = $('top').classList.contains('glass'); $('top').classList.toggle('glass', scrollY > (glass ? 8 : 32)); };
addEventListener('scroll', shrink, { passive: true });
shrink();

form.addEventListener('change', () => { problemMenu.value = form.elements.scenario.value; check(); });
form.addEventListener('submit', (event) => event.preventDefault());
$('replay').addEventListener('click', () => check());
$('fix').addEventListener('click', () => check(true));
$('ask').addEventListener('click', ask);

const info = await fetch('/api/info').then((r) => r.json()).catch(() => ({}));
aiOn = info.ai === true;
if (typeof info.repoUrl === 'string' && info.repoUrl.startsWith('https://github.com/')) { $('repo').href = info.repoUrl; $('repo').hidden = false; }
await intro();
problemMenu.value = form.elements.scenario.value; // A reload can keep an earlier choice.
check();
