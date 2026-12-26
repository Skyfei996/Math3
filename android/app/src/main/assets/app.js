'use strict';

const $ = id => document.getElementById(id);
const on = (id, action) => { $(id).onclick = action; };
let model, pageIndex, toastTimer;

function busy(message) {
  if (message) $('toast').hidden = true;
  $('busy').hidden = !message;
  $('progress').textContent = message || '';
}

window.uploadProgress = function(sent) {
  busy('已传 ' + sent + ' / ' + model.pages.length + ' 页…');
};

function notify(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3800);
}

function sheet(id) {
  $('toast').hidden = true;
  $('shade').hidden = !id;
  for (const name of ['pairSheet', 'preview', 'success']) $(name).hidden = id !== name;
  document.body.classList.toggle('dialog', Boolean(id));
  if (id !== 'preview') $('photo').removeAttribute('src');
  if (id !== 'pairSheet') $('code').value = '';
}

function setMode(kind) {
  const book = kind === 'book';
  model.kind = kind;
  $('problem').setAttribute('aria-pressed', String(!book));
  $('bookMode').setAttribute('aria-pressed', String(book));
  $('shootText').textContent = book ? '拍摄课本' : '拍摄题目';
  $('note').placeholder = book ? '例如，讲讲这个定理的适用条件。' : '例如，只讲第 3 题，先给提示。';
}

function showPages() {
  const pages = model.pages;
  $('empty').hidden = pages.length > 0;
  $('draft').hidden = pages.length === 0;
  $('count').textContent = '共 ' + pages.length + ' 页';
  $('pages').textContent = '';
  pages.forEach((name, i) => {
    const card = document.createElement('button');
    card.className = 'page';
    const thumb = document.createElement('img');
    thumb.loading = 'lazy';
    thumb.alt = '预览第 ' + (i + 1) + ' 页';
    thumb.src = 'thumb/' + name;
    const badge = document.createElement('span');
    badge.textContent = i + 1;
    card.append(thumb, badge);
    card.onclick = () => preview(i);
    $('pages').append(card);
  });
  $('sendText').textContent = model.online ? '上传 ' + pages.length + ' 页到电脑' : '连接电脑后上传';
}

function preview(index) {
  pageIndex = index;
  sheet('preview');
  $('photo').classList.remove('zoom');
  $('photo').src = 'image/' + model.pages[index];
  $('position').textContent = '第 ' + (index + 1) + ' 页，共 ' + model.pages.length + ' 页';
  $('left').disabled = index === 0;
  $('rightward').disabled = index === model.pages.length - 1;
}

function receipt() {
  $('receipt').textContent = model.receipt + '  ·  ' + timeOf(model.sent);
  $('prompt').textContent = model.receipt.startsWith('课本') ?
    '“请讲解我刚上传的课本，结合例子讲清楚知识点。”' :
    '“请看我刚上传的题目，先给思路，再分步讲解。”';
  sheet('success');
}

function timeOf(value) {
  const date = new Date(value);
  const two = n => String(n).padStart(2, '0');
  return (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日 ' + two(date.getHours()) + ':' + two(date.getMinutes());
}

function connection() {
  $('connect').classList.toggle('online', model.online);
  $('connection').textContent = model.online ? '已连接' : '连接电脑';
  $('guideTitle').textContent = model.online ? '已连接 ' + model.ip : model.ip ? '重新连接电脑' : '第一次连接电脑';
  $('guideBody').textContent = model.online ? '上传后，让 Agent 讲解最新一组。' :
    '请先在电脑上双击 Start.cmd。';
  $('recent').hidden = !model.sent;
  if (model.sent) $('last').textContent = timeOf(model.sent) + ' 已上传' + model.receipt;
}

window.receive = function(data) {
  busy();
  const previous = model;
  model = data;
  const start = !previous || data.type === 'init';
  if (start || data.type === 'sent') {
    $('note').value = data.note;
    setMode(data.kind);
  }
  connection();
  if (start || previous.online !== data.online || previous.pages.join() !== data.pages.join()) showPages();
  switch (data.type) {
    case 'found':
      $('address').value = data.found;
      $('fingerprint').textContent = data.fingerprint.match(/.{4}/g).join(' ');
      $('pairForm').hidden = false;
      $('pairError').textContent = '';
      break;
    case 'paired':
      sheet();
      notify('已连接 ' + data.ip);
      break;
    case 'changed':
      if (pageIndex >= 0 && data.pages.length) preview(pageIndex);
      else sheet();
      break;
    case 'sent':
      window.scrollTo(0, 0);
      receipt();
      break;
    case 'error':
      if (!$('pairSheet').hidden) {
        $('pairError').textContent = data.message;
        if (!data.found) $('pairForm').hidden = true;
        $('code').value = '';
      } else notify(data.message);
      break;
    default:
      if (data.message) notify(data.message);
  }
};

function find(address) {
  $('pairForm').hidden = true;
  $('pairError').textContent = '';
  $('code').value = '';
  busy('正在查找电脑…');
  Phone.find(address);
}

function connect() {
  $('address').value = model.ip;
  $('pairError').textContent = '';
  $('pairForm').hidden = true;
  sheet('pairSheet');
  if (!model.online) find('');
}

function change(direction) {
  const current = pageIndex;
  pageIndex = direction ? current + direction : -1;
  busy(direction ? '正在调整页序…' : '正在移除…');
  Phone.change(current, direction);
}

function capture(camera) {
  busy(camera ? '正在打开相机…' : '正在读取图片…');
  Phone.capture(camera);
}

function edit(kind) {
  setMode(kind);
  Phone.edit(kind, $('note').value);
}

on('problem', () => edit('problem'));
on('bookMode', () => edit('book'));
on('shoot', () => capture(true));
on('more', () => capture(true));
on('choose', () => capture(false));
on('pick', () => capture(false));
on('photo', () => $('photo').classList.toggle('zoom'));
on('left', () => change(-1));
on('rightward', () => change(1));
on('remove', () => change(0));
$('note').oninput = () => Phone.edit(model.kind, $('note').value);
on('connect', connect);
on('guide', connect);
on('discover', () => find(''));
on('manual', () => find($('address').value.trim()));
$('address').oninput = () => { $('pairForm').hidden = true; };
$('code').oninput = () => { $('code').value = $('code').value.replace(/\D/g, ''); };
on('pair', () => {
  if ($('code').value.length !== 6) {
    $('pairError').textContent = '请输入 6 位配对码。';
    return;
  }
  busy('正在配对…');
  Phone.pair($('code').value);
});
on('send', () => {
  if (!model.online) return connect();
  $('note').blur();
  Phone.edit(model.kind, $('note').value);
  busy('正在上传 ' + model.pages.length + ' 页…');
  Phone.send();
});
on('recent', receipt);
on('done', () => sheet());
for (const button of document.querySelectorAll('.close')) button.onclick = () => sheet();
on('shade', e => { if (e.target === $('shade')) sheet(); });
window.nativeBack = function() {
  if (!$('busy').hidden) return true;
  if ($('shade').hidden) return false;
  sheet();
  return true;
};
busy('正在打开…');
Phone.init();
