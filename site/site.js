const byId = id => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const menu = document.querySelector('.menu');
function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  byId('links').classList.toggle('open', open);
}
menu.addEventListener('click', () => {
  const open = menu.getAttribute('aria-expanded') !== 'true';
  setMenu(open);
  if (open) byId('links').querySelector('a').focus({ preventScroll: true });
});
document.querySelector('nav').addEventListener('focusout', event => {
  if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false);
});
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) setMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && byId('links').classList.contains('open')) {
    setMenu(false);
    menu.focus();
  }
});

function choiceGroup(attribute, select) {
  const buttons = document.querySelectorAll('[data-' + attribute + ']');
  for (const button of buttons) {
    button.addEventListener('click', () => {
      for (const option of buttons) option.setAttribute('aria-pressed', String(option === button));
      select(button.dataset[attribute]);
    });
  }
}

const screens = {
  'overview': ['Orangepost overview showing delivery volume, recent mail and domain reputation',
    'Track delivery, bounces and domain reputation in one place.'],
  'composer-send': ['Broadcast composer showing a campaign ready for review',
    'Check a broadcast and choose when it goes out.'],
  'audience': ['Audience dashboard listing contacts and subscription status',
    'Organize contacts and see who is subscribed.'],
  'automations': ['Workflow waiting for a first project, with a separate reminder branch after three days',
    'Wait for a first project. Remind only the people who need it.'],
  'assistant': ['ChatGPT side panel running workspace tools and creating a draft workflow beside the automations list, using example data',
    'Chat with live page context and 24 draft-safe Orangepost tools.'],
};
const tour = document.querySelector('.tour');
const views = Object.keys(screens);
const caption = byId('caption');
let screenImage = byId('screen');
let currentView = 'overview';
let currentTheme = 'light';
let pendingImage;
let transition;

function screenUrl(view, theme) {
  const extension = view === 'automations' || view === 'assistant' ? '.webp' : '.png';
  return 'assets/' + view + (theme === 'light' ? '-light' : '') + extension;
}

async function showScreen() {
  const view = tour.querySelector('[data-screen][aria-pressed=true]').dataset.screen;
  const theme = tour.querySelector('[data-theme][aria-pressed=true]').dataset.theme;
  const next = new Image();
  pendingImage = next;
  next.src = screenUrl(view, theme);
  next.alt = screens[view][0];
  // Keep the last frame visible until the new one can paint, even on a slow connection.
  try {
    await next.decode();
  } catch {
    if (pendingImage !== next) return;
    pendingImage = null;
    for (const button of tour.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.screen === currentView || button.dataset.theme === currentTheme));
    }
    caption.textContent = 'Couldn’t load that preview. Try again.';
    return;
  }
  if (pendingImage !== next) return;
  pendingImage = null;
  caption.textContent = screens[view][1];
  if (currentView === view && currentTheme === theme) return;

  const direction = Math.sign(views.indexOf(view) - views.indexOf(currentView));
  const old = screenImage;
  transition?.finish();
  old.removeAttribute('id');
  old.alt = '';
  next.id = 'screen';
  old.after(next);
  screenImage = next;
  currentView = view;
  currentTheme = theme;

  if (reducedMotion.matches || !next.animate) {
    old.remove();
    return;
  }
  const timing = { duration: 440, easing: 'cubic-bezier(.22,.78,.23,1)' };
  if (direction) {
    old.animate([{ transform: 'none' }, { transform: 'translateX(' + (-direction * 12) + '%)' }], timing);
    transition = next.animate([{ transform: 'translateX(' + (direction * 100) + '%)' }, { transform: 'none' }], timing);
    caption.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 260 });
  } else {
    // The reveal starts beside the theme control, leaving the dashboard perfectly aligned.
    transition = next.animate([
      { clipPath: 'circle(0% at 96% 100%)' },
      { clipPath: 'circle(145% at 96% 100%)' }
    ], { ...timing, duration: 520 });
  }
  transition.finished.then(() => old.remove());
}
choiceGroup('screen', showScreen);
choiceGroup('theme', showScreen);
function choosePreview(view) {
  if (!views.includes(view)) return;
  tour.querySelector('[data-screen="' + view + '"]').click();
}
for (const link of document.querySelectorAll('[data-preview]')) {
  link.addEventListener('click', () => choosePreview(link.dataset.preview));
}
choosePreview(new URLSearchParams(location.search).get('view'));
const preview = document.querySelector('dialog');
document.querySelector('.screenshot').addEventListener('click', () => {
  const image = preview.querySelector('img');
  const selected = pendingImage || screenImage;
  image.src = selected.src;
  image.alt = selected.alt;
  preview.showModal();
  image.parentElement.scrollTo(0, 0);
});
preview.addEventListener('click', event => {
  if (event.target === preview || event.target.closest('button')) preview.close();
});

const examples = {
  ts: `<b>import</b> { Resend } <b>from</b> <em>'resend'</em>;

<b>const</b> resend = <b>new</b> Resend(process.env.ORANGEPOST_API_KEY);

<b>await</b> resend.emails.<b>send</b>({
  from: <em>'hello@mail.example.com'</em>,
  to: <em>'ines@example.net'</em>,
  subject: <em>'Your first delivery'</em>,
  text: <em>'Hello from Orangepost!'</em>,
});`,
  curl: `<b>curl</b> "$RESEND_BASE_URL/emails" \\
  -H <em>"Authorization: Bearer $ORANGEPOST_API_KEY"</em> \\
  -H <em>"Content-Type: application/json"</em> \\
  -d <em>'{
    "from": "hello@mail.example.com",
    "to": "ines@example.net",
    "subject": "Your first delivery",
    "text": "Hello from Orangepost!"
  }'</em>`,
};
function showExample(language) {
  byId('example').innerHTML = examples[language];
}
showExample('ts');
choiceGroup('lang', showExample);

for (const button of document.querySelectorAll('[data-copy]')) {
  const label = button.querySelector('span');
  label.setAttribute('aria-live', 'polite');
  let timer;
  button.addEventListener('click', async () => {
    const source = byId(button.dataset.copy);
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(source.textContent);
      label.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      label.textContent = 'Copy manually';
    }
    timer = setTimeout(() => { label.textContent = 'Copy'; }, 2200);
  });
}

// A local walkthrough. No requests, addresses or credentials leave the page.
const steps = [
  ['POST /emails', '200 OK', 0],
  ['email.sent', '+ 0.2s', 200],
  ['email.delivered', '+ 1.4s', 1200],
];
const run = byId('run');
run.addEventListener('click', async () => {
  const events = byId('events');
  run.disabled = true;
  events.replaceChildren();
  const press = byId('press');
  press.classList.remove('running');
  void press.offsetWidth; // Reset the press before replaying the same animation.
  press.classList.add('running');
  for (const [name, status, delay] of steps) {
    if (delay && !reducedMotion.matches) await new Promise(resolve => setTimeout(resolve, delay));
    const entry = document.createElement('li');
    const result = document.createElement('span');
    result.textContent = status;
    entry.className = 'event';
    entry.append(name, result);
    events.append(entry);
  }
  run.firstChild.textContent = 'Run again ';
  run.disabled = false;
});

const volume = byId('volume');
function estimate() {
  const count = Number(volume.value);
  const cents = Math.max(count / 1000 - 3, 0) * 35;
  byId('count').value = count.toLocaleString('en-US');
  byId('usage').textContent = '$' + (cents / 100).toFixed(2);
  byId('total').textContent = '$' + (5 + cents / 100).toFixed(2);
}
volume.addEventListener('input', estimate);
estimate();

// Play once when the scheduling walkthrough is visible. A manual pause sticks.
const schedule = document.querySelector('.walkthrough video');
const playback = byId('playback');
let autoPlay = !reducedMotion.matches;
function playSchedule() {
  schedule.play().catch(() => { playback.textContent = 'Play demo'; });
}
if (schedule.canPlayType('video/mp4')) {
  playback.hidden = false;
  schedule.addEventListener('play', () => { playback.textContent = 'Pause demo'; });
  schedule.addEventListener('pause', () => { playback.textContent = schedule.ended ? 'Replay demo' : 'Play demo'; });
  schedule.addEventListener('ended', () => { autoPlay = false; });
  playback.addEventListener('click', () => {
    autoPlay = false;
    if (schedule.paused) playSchedule();
    else schedule.pause();
  });
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      autoPlay = false;
      schedule.pause();
    }
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < .6) schedule.pause();
      else if (autoPlay) playSchedule();
    }, { threshold: .6 }).observe(schedule);
  }
}

// Fold away the intro as soon as someone starts navigating.
const root = document.documentElement;
const splash = document.querySelector('.splash');
const showcase = document.querySelector('.showcase');
const stage = showcase.querySelector('.stage');

// Anchor the cloud line to the first fold, clamped to the dashboard on tall screens.
function positionClouds() {
  const available = window.innerHeight - showcase.getBoundingClientRect().top - window.scrollY;
  const height = stage.offsetHeight;
  showcase.style.setProperty('--horizon', Math.min(height, Math.max(height * .4, available)) + 'px');
}
positionClouds();
window.addEventListener('resize', positionClouds);
if ('ResizeObserver' in window) {
  const bounds = new ResizeObserver(positionClouds);
  bounds.observe(document.querySelector('.hero'));
  bounds.observe(stage);
}
function finishRise() {
  if (root.classList.contains('rising')) root.classList.remove('rising', 'with-cover');
}
stage.addEventListener('animationend', event => {
  if (event.animationName === 'surface') finishRise();
});
showcase.addEventListener('focusin', finishRise);
function finishIntro() {
  if (root.classList.contains('intro')) root.classList.remove('intro');
  finishRise();
}
splash.addEventListener('animationend', event => {
  if (event.animationName === 'uncover') root.classList.remove('intro');
});
splash.addEventListener('pointerdown', finishIntro);
window.addEventListener('wheel', finishIntro, { passive: true });
window.addEventListener('touchmove', finishIntro, { passive: true });
window.addEventListener('keydown', finishIntro);
reducedMotion.addEventListener('change', finishIntro);
document.querySelector('.replay').addEventListener('click', () => {
  if (reducedMotion.matches) return;
  setMenu(false);
  window.scrollTo({ top: 0, behavior: 'instant' });
  document.querySelector('nav .brand').focus({ preventScroll: true });
  root.classList.add('intro', 'rising', 'with-cover');
});

function buildInbox() {
  const list = document.querySelector('.mail');
  const rows = Array.from(list.children);
  const empty = document.querySelector('.empty');
  let folder = 'all';

  function refresh() {
    const unread = rows.filter(row => !row.classList.contains('read')).length;
    byId('unread').textContent = unread || '';
    byId('read').textContent = unread ? 'Mark all as read' : 'Mark all unread';
    for (const row of rows) {
      row.hidden = folder === 'starred' && !row.querySelector('[aria-pressed="true"]');
    }
    empty.hidden = rows.some(row => !row.hidden);
  }

  for (const row of rows) {
    const link = row.querySelector('a');
    const name = link.querySelector('strong').textContent;
    const glyph = link.getAttribute('href').startsWith('#') ? 'arrow' : 'external';
    link.insertAdjacentHTML('beforeend', '<svg aria-hidden="true"><use href="#' + glyph + '"/></svg>');
    link.addEventListener('click', () => {
      row.classList.add('read');
      refresh();
    });
    const star = document.createElement('button');
    star.className = 'star';
    star.setAttribute('aria-label', 'Star ' + name);
    star.setAttribute('aria-pressed', 'false');
    star.innerHTML = '<svg aria-hidden="true"><use href="#star"/></svg>';
    star.addEventListener('click', () => {
      star.setAttribute('aria-pressed', String(star.getAttribute('aria-pressed') !== 'true'));
      refresh();
      if (row.hidden) document.querySelector('[data-folder="starred"]').focus();
    });
    row.prepend(star);
  }
  choiceGroup('folder', value => {
    folder = value;
    refresh();
  });
  byId('read').addEventListener('click', () => {
    const markRead = rows.some(row => !row.classList.contains('read'));
    for (const row of rows) row.classList.toggle('read', markRead);
    refresh();
  });
  refresh();
}
buildInbox();

// Animate only when an element first enters the viewport. Content stays
// visible when scripting or the animation API is unavailable.
if ('IntersectionObserver' in window && !reducedMotion.matches) {
  const reveal = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      reveal.unobserve(target);
      if (reducedMotion.matches) continue;
      const items = target.matches('.mail') ? Array.from(target.children) : [target];
      items.forEach((item, index) => item.animate([
        { opacity: .2, transform: 'translateY(22px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { delay: index * 70, duration: 540, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' }));
    }
  }, { threshold: .12 });
  document.querySelectorAll('.heading, .demo, .invoice, .mail, .signature, .terminal').forEach(element => reveal.observe(element));
}
